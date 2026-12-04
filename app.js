/**
 * SR Sales Monitor - Core Application Logic
 * Implements IndexedDB storage, WhatsApp DSR parser, calculations, and Chart.js UI bindings.
 */

// Application State
const state = {
    currentTab: 'overview',
    reports: [],
    settings: {
        prices: {
            bottles: 45.00,
            pouches: 8.3465,
            loose: 350.00
        },
        cartonSizes: {
            bottles: 24,
            pouches: 150,
            loose: 1
        },
        cloud: {
            supabaseUrl: '',
            supabaseKey: '',
            portalUrl: 'mobile-entry.html'
        }
    },
    phoneMappings: {}, // Matches normalized phone number to SR Name (e.g., "917777991045": "Kamini Parekh")
    salesRepsList: {
        "Kamini (Surat)": "Active",
        "Krish (Baroda)": "Active",
        "Jignesh Vadodariya (Rajkot)": "Active",
        "Bipin (AHM)": "Active",
        "Prakash (Vapi)": "Active",
        "Krunal (Vapi)": "Active"
    },
    parsedPreview: [], // Holds temporarily parsed records before confirming
    lastParseSkipped: [], // Diagnostics for unparsed chat messages
    selectedRep: null, // Holds currently selected sales rep for detailed view
    selectedDistributor: null, // Holds currently selected distributor for detailed view
    calls: [], // Holds distributor calls & field visits
    targets: [], // Holds sales rep monthly targets
    callFilters: {
        search: '',
        rep: 'all',
        type: 'all',
        status: 'all'
    },
    activeAttachmentCall: null,
    charts: {
        salesTrend: null,
        repShare: null,
        repTrend: null,
        distTrend: null,
        beatComparison: null,
        momRevenue: null,
        momCategory: null,
        repComparison: null
    }
};

// Database Configurations
const DB_NAME = 'SRSalesMonitorDB';
const DB_VERSION = 2;
let db = null;

// Initialize App
document.addEventListener('DOMContentLoaded', () => {
    initDatabase()
        .then(() => loadSettings())
        .then(() => loadPhoneMappings())
        .then(() => loadSalesRepsList())
        .then(() => loadReportsFromDb())
        .then(() => loadCallsFromDb())
        .then(() => loadTargetsFromDb())
        .then(() => {
            initUI();
            updateDashboard();
        })
        .catch(err => {
            console.error('Database initialization failed:', err);
            alert('Could not initialize the database. Please reload or make sure cookies/local storage are enabled.');
        });
});

// ==========================================
// DATABASE MODULE (IndexedDB)
// ==========================================

function initDatabase() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        
        request.onerror = (e) => reject(e.target.error);
        request.onsuccess = (e) => {
            db = e.target.result;
            resolve();
        };
        
        request.onupgradeneeded = (e) => {
            const database = e.target.result;
            
            // Create store for sales reports
            if (!database.objectStoreNames.contains('reports')) {
                const reportStore = database.createObjectStore('reports', { keyPath: 'id', autoIncrement: true });
                reportStore.createIndex('date', 'date', { unique: false });
                reportStore.createIndex('sender', 'sender', { unique: false });
                reportStore.createIndex('beat', 'beat', { unique: false });
            }
            
            // Create store for settings
            if (!database.objectStoreNames.contains('settings')) {
                database.createObjectStore('settings', { keyPath: 'key' });
            }

            // Create store for distributor calls & leads
            if (!database.objectStoreNames.contains('calls')) {
                const callsStore = database.createObjectStore('calls', { keyPath: 'id', autoIncrement: true });
                callsStore.createIndex('date', 'date', { unique: false });
                callsStore.createIndex('sender', 'sender', { unique: false });
                callsStore.createIndex('distributor', 'distributor', { unique: false });
                callsStore.createIndex('status', 'status', { unique: false });
                callsStore.createIndex('followup_date', 'followup_date', { unique: false });
            }

            // Create store for sales targets
            if (!database.objectStoreNames.contains('targets')) {
                const targetsStore = database.createObjectStore('targets', { keyPath: 'id', autoIncrement: true });
                targetsStore.createIndex('rep_name', 'rep_name', { unique: false });
                targetsStore.createIndex('month', 'month', { unique: false });
            }
        };
    });
}

function loadSettings() {
    if (!db) return Promise.resolve();
    return new Promise((resolve) => {
        const tx = db.transaction('settings', 'readonly');
        const store = tx.objectStore('settings');
        
        const req = store.get('pricing_config');
        req.onsuccess = (e) => {
            if (e.target.result) {
                state.settings = e.target.result.value;
                
                // Backwards compatibility safety check
                if (!state.settings.cloud) {
                    state.settings.cloud = {
                        supabaseUrl: '',
                        supabaseKey: '',
                        portalUrl: 'mobile-entry.html'
                    };
                }
                
                // Update input values in DOM if they exist
                document.getElementById('price-bottles').value = state.settings.prices.bottles;
                document.getElementById('price-pouches').value = state.settings.prices.pouches;
                document.getElementById('price-loose').value = state.settings.prices.loose;
                
                document.getElementById('cloud-supabase-url').value = state.settings.cloud.supabaseUrl || '';
                document.getElementById('cloud-supabase-key').value = state.settings.cloud.supabaseKey || '';
                document.getElementById('cloud-portal-url').value = state.settings.cloud.portalUrl || 'mobile-entry.html';
                
                updateCloudSyncUI();
            }
            resolve();
        };
        req.onerror = () => resolve();
    });
}

function saveSettingsToDb() {
    if (!db) return Promise.reject('No database connection');
    return new Promise((resolve, reject) => {
        const tx = db.transaction('settings', 'readwrite');
        const store = tx.objectStore('settings');
        const req = store.put({ key: 'pricing_config', value: state.settings });
        
        req.onsuccess = () => resolve();
        req.onerror = (e) => reject(e.target.error);
    });
}

function loadPhoneMappings() {
    if (!db) return Promise.resolve();
    return new Promise((resolve) => {
        const tx = db.transaction('settings', 'readonly');
        const store = tx.objectStore('settings');
        const req = store.get('phone_mappings');
        
        req.onsuccess = (e) => {
            if (e.target.result) {
                state.phoneMappings = e.target.result.value || {};
            } else {
                // Pre-populate default mappings requested by the user
                state.phoneMappings = {
                    "9904022105": "Jignesh Vadodariya (Rajkot)",
                    "8866730068": "Bipin (AHM)",
                    "7777991045": "Kamini (Surat)",
                    "9662666884": "Krish (Baroda)",
                    "9033995424": "Krunal (Vapi)",
                    "9408326006": "Prakash (Vapi)"
                };
                savePhoneMappingsToDb();
            }
            renderPhoneMappingsTable();
            resolve();
        };
        req.onerror = () => resolve();
    });
}

function savePhoneMappingsToDb() {
    if (!db) return Promise.reject('No database connection');
    return new Promise((resolve, reject) => {
        const tx = db.transaction('settings', 'readwrite');
        const store = tx.objectStore('settings');
        const req = store.put({ key: 'phone_mappings', value: state.phoneMappings });
        
        req.onsuccess = () => {
            renderPhoneMappingsTable();
            resolve();
        };
        req.onerror = (e) => reject(e.target.error);
    });
}

function normalizePhone(num) {
    if (num === null || num === undefined) return '';
    return String(num).replace(/[^\d]/g, '');
}

function lookupPhoneMapping(phoneStr) {
    if (!phoneStr || !state.phoneMappings) return null;
    const digits = String(phoneStr).replace(/[^\d]/g, '');
    if (digits.length < 10) return null;
    
    const last10 = digits.slice(-10);
    for (const key in state.phoneMappings) {
        const cleanKey = String(key).replace(/[^\d]/g, '');
        if (cleanKey.slice(-10) === last10) {
            return state.phoneMappings[key];
        }
    }
    return null;
}

function stripInvisibleChars(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/[\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, '')
        .replace(/[\u00a0\u202f]/g, ' ');
}

function isRepInRegistry(name) {
    if (!name || !state.salesRepsList) return false;
    const clean = stripInvisibleChars(name).replace(/^[~\s]+/, '').replace(/\s+/g, ' ').trim().toLowerCase();
    return Object.keys(state.salesRepsList).some(rep => rep.trim().toLowerCase() === clean);
}

function ensureRepRegisteredInList(name, status = 'Active') {
    if (!name) return false;
    const cleaned = stripInvisibleChars(name).replace(/^[~\s]+/, '').replace(/\s+/g, ' ').trim();
    if (!cleaned || cleaned.toLowerCase() === 'unknown sr' || cleaned.toLowerCase() === 'head office') return false;
    
    // Skip pure raw phone numbers unless mapped
    const digitsOnly = cleaned.replace(/[^\d]/g, '');
    if (digitsOnly.length >= 10 && digitsOnly.length === cleaned.replace(/[\s+\-()]/g, '').length) {
        return false;
    }

    const cleanLower = cleaned.toLowerCase();
    const existing = Object.keys(state.salesRepsList).find(r => r.trim().toLowerCase() === cleanLower);
    if (!existing) {
        state.salesRepsList[cleaned] = status;
        return true;
    }
    return false;
}

function resolveRegisteredRepName(name) {
    if (name === null || name === undefined) return 'Unknown SR';
    const strName = stripInvisibleChars(name)
        .replace(/^[~\s]+/, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!strName) return 'Unknown SR';
    const clean = strName.toLowerCase();
    
    // 1. Try to resolve via phone mapping first
    const mappedName = lookupPhoneMapping(strName);
    if (mappedName && mappedName !== strName) {
        return resolveRegisteredRepName(mappedName);
    }
    
    // 2. Try to match against the sales reps registry list keys
    if (state.salesRepsList) {
        const reps = Object.keys(state.salesRepsList);
        // Exact match (case-insensitive)
        for (const rep of reps) {
            if (clean === rep.trim().toLowerCase()) {
                return rep;
            }
        }
        // Substring or first-word / reversed-word match
        for (const rep of reps) {
            const repLower = rep.trim().toLowerCase();
            if (repLower.includes(clean) || clean.includes(repLower)) {
                return rep;
            }
            
            const repWords = repLower.split(/[\s(),/-]+/).filter(w => w.length >= 3);
            const cleanWords = clean.split(/[\s(),/-]+/).filter(w => w.length >= 3);
            if (repWords.length > 0 && cleanWords.length > 0) {
                if (repWords[0] === cleanWords[0]) {
                    return rep;
                }
                // Match shared primary name (length >= 4) even if first/last name swapped (e.g. "Sheikh Aamir" vs "Aamir Husen")
                if (repWords.some(rw => rw.length >= 4 && cleanWords.includes(rw))) {
                    return rep;
                }
                // Minor spelling fold (aa -> a, ee -> i/e) on primary name (length >= 4)
                const fold = w => w.replace(/aa/g, 'a').replace(/ee/g, 'i').replace(/oo/g, 'u');
                if (repWords.some(rw => rw.length >= 4 && cleanWords.some(cw => cw.length >= 4 && fold(rw) === fold(cw)))) {
                    return rep;
                }
            }
        }
    }
    
    // 3. Fallback to raw phone digits matching if not resolved
    const digits = strName.replace(/[^\d]/g, '');
    if (digits.length >= 10) {
        if (digits.endsWith('9904022105')) return 'Jignesh Vadodariya (Rajkot)';
        if (digits.endsWith('8866730068')) return 'Bipin (AHM)';
        if (digits.endsWith('7777991045')) return 'Kamini (Surat)';
        if (digits.endsWith('9662666884')) return 'Krish (Baroda)';
        if (digits.endsWith('9033995424') || digits.endsWith('903395424')) return 'Krunal (Vapi)';
        if (digits.endsWith('9408326006')) return 'Prakash (Vapi)';
    }
    
    return strName;
}

function normalizeDistributorName(name) {
    if (!name) return 'Direct Retailer';
    const clean = String(name).trim();
    const lower = clean.toLowerCase();
    
    // Strip leading "Distributors . : " prefix or similar if present
    let raw = clean.replace(/^(?:distributor[s]?|distributo)[\s.:;=-]*/i, '').trim();
    const rawLower = raw.toLowerCase();
    
    if (rawLower.includes('egal') || rawLower.includes('egale')) {
        return 'Egal Marketing';
    }
    if (rawLower.includes('pooja')) {
        return 'Pooja Trading';
    }
    if (rawLower.includes('kalavati') || rawLower.includes('kalavti')) {
        return 'Kalavati Enterprises';
    }
    if (rawLower.includes('lavya')) {
        return 'Lavya Enterprises';
    }
    if (rawLower.includes('evergreen')) {
        return 'Evergreen Marketing';
    }
    if (rawLower.includes('sahkar') || rawLower.includes('shakar')) {
        return 'Sahkar Agency';
    }
    if (rawLower.includes('shifa') || rawLower.includes('seffa')) {
        return 'Shifa Agency';
    }
    if (rawLower.includes('devanshi') || rawLower.includes('divanshi') || rawLower.includes('divansi')) {
        return 'Devanshi Enterprises';
    }
    if (rawLower.includes('maa enterprise') || rawLower.includes('maa enterprises')) {
        return 'Maa Enterprises';
    }
    if (rawLower.includes('kanika')) {
        return 'Kanika Enterprises';
    }
    if (rawLower.includes('mango')) {
        return 'Mango Associates';
    }
    
    // Return capitalized title case as fallback
    return raw.replace(/\b\w/g, c => c.toUpperCase());
}

function loadReportsFromDb() {
    if (!db) return Promise.reject('No database connection');
    return new Promise((resolve, reject) => {
        const tx = db.transaction('reports', 'readonly');
        const store = tx.objectStore('reports');
        const req = store.getAll();
        
        req.onsuccess = (e) => {
            state.reports = e.target.result || [];
            // Sort reports chronologically
            state.reports.sort((a, b) => new Date(a.date) - new Date(b.date));
            populateFilterDropdowns();
            resolve();
        };
        req.onerror = (e) => reject(e.target.error);
    });
}

function saveReportsToDb(records) {
    if (!db) return Promise.reject('No database connection');
    return new Promise((resolve, reject) => {
        const tx = db.transaction('reports', 'readwrite');
        const store = tx.objectStore('reports');
        
        records.forEach(rec => {
            // Ensure fields are properly formatted
            rec.bottles = parseInt(rec.bottles) || 0;
            rec.pouches = parseInt(rec.pouches) || 0;
            rec.loose = parseInt(rec.loose) || 0;
            rec.value = parseFloat(rec.value) || 0;
            
            store.put(rec);
        });
        
        tx.oncomplete = () => {
            loadReportsFromDb().then(resolve);
        };
        tx.onerror = (e) => reject(e.target.error);
    });
}

function deleteReportFromDb(id) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction('reports', 'readwrite');
        const store = tx.objectStore('reports');
        const req = store.delete(id);
        
        req.onsuccess = () => {
            loadReportsFromDb().then(resolve);
        };
        req.onerror = (e) => reject(e.target.error);
    });
}

window.deleteRepHistoryRecord = function(id) {
    if (!confirm('Are you sure you want to delete this sales record? This will permanently remove it from your dashboard.')) return;
    deleteReportFromDb(id)
        .then(() => {
            renderRepsLeaderboard();
            updateDashboard();
        })
        .catch(err => {
            alert('Failed to delete record: ' + err);
        });
};

function deduplicateDatabaseRecords(silent = false) {
    if (!db) return Promise.reject('No database connection');
    
    return new Promise((resolve, reject) => {
        const tx = db.transaction('reports', 'readonly');
        const store = tx.objectStore('reports');
        const req = store.getAll();
        
        req.onsuccess = (e) => {
            const allReports = e.target.result || [];
            if (allReports.length === 0) {
                if (!silent) alert('No reports found in the database.');
                return resolve(0);
            }
            
            const seen = new Map();
            const duplicateIds = [];
            
            allReports.forEach(r => {
                const senderNorm = resolveRegisteredRepName(r.sender).trim().toLowerCase();
                const beatNorm = (r.beat || '').trim().toLowerCase();
                const distNorm = normalizeDistributorName(r.distributor || '').trim().toLowerCase();
                const dateNorm = (r.date || '').trim();
                const b = parseInt(r.bottles) || 0;
                const p = parseInt(r.pouches) || 0;
                const l = parseInt(r.loose) || 0;
                const val = Math.round((parseFloat(r.value) || 0) * 100) / 100;
                
                const key = `${dateNorm}|${senderNorm}|${beatNorm}|${distNorm}|${b}|${p}|${l}|${val}`;
                
                if (seen.has(key)) {
                    duplicateIds.push(r.id);
                } else {
                    seen.set(key, r.id);
                }
            });
            
            if (duplicateIds.length === 0) {
                if (!silent) alert('No duplicate sales records found! All records in your database are unique.');
                return resolve(0);
            }
            
            const confirmed = silent ? true : confirm(
                `Found ${duplicateIds.length} duplicate sales record(s) in your database (e.g. repeated records on 04-11).\n\n` +
                `This will remove the repeated duplicate entries while safely preserving the original unique sales.\n\n` +
                `Do you want to clean them up now?`
            );
            
            if (!confirmed) return resolve(0);
            
            const delTx = db.transaction('reports', 'readwrite');
            const delStore = delTx.objectStore('reports');
            
            duplicateIds.forEach(id => {
                delStore.delete(id);
            });
            
            delTx.oncomplete = () => {
                loadReportsFromDb().then(() => {
                    renderRepsLeaderboard();
                    updateDashboard();
                    if (!silent) {
                        alert(`Successfully removed ${duplicateIds.length} duplicate record(s)! Your database and history have been cleaned.`);
                    }
                    resolve(duplicateIds.length);
                });
            };
            
            delTx.onerror = (err) => {
                const errMsg = err.target ? err.target.error : err;
                if (!silent) alert('Failed to remove duplicates: ' + errMsg);
                reject(errMsg);
            };
        };
        req.onerror = (e) => reject(e.target.error);
    });
}

// --- Calls & Targets Database Handlers ---
function loadCallsFromDb() {
    if (!db) return Promise.reject('No database connection');
    return new Promise((resolve, reject) => {
        try {
            const tx = db.transaction('calls', 'readonly');
            const store = tx.objectStore('calls');
            const req = store.getAll();
            req.onsuccess = (e) => {
                state.calls = e.target.result || [];
                state.calls.sort((a, b) => {
                    const dtA = (a.date || '') + ' ' + (a.time || '');
                    const dtB = (b.date || '') + ' ' + (b.time || '');
                    return dtB.localeCompare(dtA);
                });
                resolve();
            };
            req.onerror = (e) => reject(e.target.error);
        } catch (err) {
            console.warn('Error reading calls store:', err);
            state.calls = [];
            resolve();
        }
    });
}

function saveCallsToDb(records) {
    if (!db) return Promise.reject('No database connection');
    return new Promise((resolve, reject) => {
        const tx = db.transaction('calls', 'readwrite');
        const store = tx.objectStore('calls');
        const list = Array.isArray(records) ? records : [records];
        list.forEach(rec => store.put(rec));
        tx.oncomplete = () => loadCallsFromDb().then(resolve);
        tx.onerror = (e) => reject(e.target.error);
    });
}

function updateCallInDb(id, updates) {
    if (!db) return Promise.reject('No database connection');
    return new Promise((resolve, reject) => {
        const tx = db.transaction('calls', 'readwrite');
        const store = tx.objectStore('calls');
        const req = store.get(id);
        req.onsuccess = (e) => {
            const call = e.target.result;
            if (!call) return reject('Call not found');
            Object.assign(call, updates);
            store.put(call);
        };
        tx.oncomplete = () => loadCallsFromDb().then(resolve);
        tx.onerror = (e) => reject(e.target.error);
    });
}

function deleteCallFromDb(id) {
    if (!db) return Promise.reject('No database connection');
    return new Promise((resolve, reject) => {
        const tx = db.transaction('calls', 'readwrite');
        const store = tx.objectStore('calls');
        store.delete(id);
        tx.oncomplete = () => loadCallsFromDb().then(resolve);
        tx.onerror = (e) => reject(e.target.error);
    });
}

function loadTargetsFromDb() {
    if (!db) return Promise.reject('No database connection');
    return new Promise((resolve, reject) => {
        try {
            const tx = db.transaction('targets', 'readonly');
            const store = tx.objectStore('targets');
            const req = store.getAll();
            req.onsuccess = (e) => {
                state.targets = e.target.result || [];
                resolve();
            };
            req.onerror = (e) => reject(e.target.error);
        } catch (err) {
            console.warn('Error reading targets store:', err);
            state.targets = [];
            resolve();
        }
    });
}

function saveTargetToDb(target) {
    if (!db) return Promise.reject('No database connection');
    return new Promise((resolve, reject) => {
        const tx = db.transaction('targets', 'readwrite');
        const store = tx.objectStore('targets');
        
        const req = store.getAll();
        req.onsuccess = () => {
            const existing = (req.result || []).find(t => t.rep_name === target.rep_name && t.month === target.month);
            if (existing) {
                target.id = existing.id;
            }
            store.put(target);
        };
        tx.oncomplete = () => loadTargetsFromDb().then(resolve);
        tx.onerror = (e) => reject(e.target.error);
    });
}

function clearDatabase() {
    return new Promise((resolve, reject) => {
        const stores = ['reports', 'settings'];
        if (db.objectStoreNames.contains('calls')) stores.push('calls');
        if (db.objectStoreNames.contains('targets')) stores.push('targets');
        
        const tx = db.transaction(stores, 'readwrite');
        stores.forEach(s => tx.objectStore(s).clear());
        
        tx.oncomplete = () => {
            state.reports = [];
            state.calls = [];
            state.targets = [];
            resolve();
        };
        tx.onerror = (e) => reject(e.target.error);
    });
}

// ==========================================
// WHATSAPP DSR REPORT PARSING ENGINE
// ==========================================

/**
 * Standardizes a raw line by removing formatting characters and price tags
 */
function cleanLineForParsing(line) {
    // Replace formatting characters with spaces to avoid joining words and numbers
    // e.g. "**Total Sachets*380*" -> "  Total Sachets 380 "
    let cleaned = line.replace(/[*_~]/g, ' ').trim();
    
    // Strip common price/mrp indicators that can confuse the quantity parser
    cleaned = cleaned.replace(/\bof\s+\d+\s*mrp\b/i, '');
    cleaned = cleaned.replace(/\bof\s+rs\.?\s*\d+\b/i, '');
    cleaned = cleaned.replace(/\bcount\b/i, '');
    cleaned = cleaned.replace(/\brs\.?\s*\d+\b/i, '');
    cleaned = cleaned.replace(/\b\d+\s*rs\b/i, '');
    cleaned = cleaned.replace(/\b\d+\s*mrp\b/i, '');
    cleaned = cleaned.replace(/\bof\s+\d+\b/i, ''); 
    
    return cleaned.trim();
}

/**
 * Parses date string in DD/MM/YYYY, DD.MM.YYYY, DD-MM-YYYY, or formats with word months (e.g. 15-Jul-2026)
 * into ISO YYYY-MM-DD. Auto-detects 2-part dates (e.g. 25/05) and appends fallbackYear.
 */
function parseDateString(dateStr, fallbackYear = null) {
    if (!dateStr) return null;
    
    let cleaned = dateStr.replace(/[*_~]/g, '').trim();
    
    // Convert written month names (e.g. Jul, June, May) to numeric values
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const lower = cleaned.toLowerCase();
    for (let i = 0; i < months.length; i++) {
        if (lower.includes(months[i])) {
            cleaned = cleaned.replace(new RegExp('(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*', 'i'), i + 1);
            break;
        }
    }
    
    // Normalize delimiters (dots, spaces, slashes) to hyphens
    cleaned = cleaned.replace(/[\s./]+/g, '-');
    
    // Parse parts
    const parts = cleaned.split('-');
    if (parts.length === 3) {
        let p1 = parts[0];
        let p2 = parts[1];
        let p3 = parts[2];
        
        // YYYY-MM-DD
        if (p1.length === 4) {
            return `${p1}-${p2.padStart(2, '0')}-${p3.padStart(2, '0')}`;
        }
        
        // Assume DD-MM-YYYY or DD-MM-YY
        let year = p3;
        if (year.length === 2) year = '20' + year;
        return `${year}-${p2.padStart(2, '0')}-${p1.padStart(2, '0')}`;
    } else if (parts.length === 2) {
        // DD-MM (2-part date)
        let day = parts[0];
        let month = parts[1];
        let year = fallbackYear || new Date().getFullYear();
        return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    }
    
    // Fallback native parse
    const p = Date.parse(dateStr);
    if (!isNaN(p)) {
        const d = new Date(p);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }
    
    return null;
}

/**
 * Extracts a numeric quantity from a line if it contains the keyword
 */
function extractQtyFromLine(cleanLine, productCategory) {
    // Separate numbers glued to known unit keywords (e.g. "10btl", "180pch", "4box")
    const normalizedLine = String(cleanLine).replace(
        /(\d)(?=(?:bottles?|btls?|bt|bot|jars?|pouches?|pch|sachets?|sch|sac|pkts?|packets?|loose|lse|ls|units?|items?|horeca|pati|patis|box|boxes|cartons?|ctns?|patiya)\b)/gi,
        '$1 '
    );

    let keyRegex;
    let cartonRegex = /\b(?:pati|patis|box|boxes|carton|cartons|case|cases|ctn|ctns|patiya)\b/i;
    
    if (productCategory === 'bottles') {
        keyRegex = /\b(?:bottles?|btls?|bt|bot|jar|jars)\b/i;
    } else if (productCategory === 'pouches') {
        keyRegex = /\b(?:pouches?|pch|sachets?|sch|sac|pkt|pkts|packets?)\b/i;
    } else if (productCategory === 'loose') {
        keyRegex = /\b(?:loose|lse|ls|units?|items?|horeca)\b/i;
    } else {
        return 0;
    }
    
    const isCarton = cartonRegex.test(normalizedLine);
    const hasCategory = keyRegex.test(normalizedLine);
    
    // The line MUST contain the category keyword to match (avoids matching generic summary lines like "Total sales in cartons")
    if (!hasCategory) return 0;
    
    // Find all numbers in the line
    const numRegex = /\b\d[\d,]*\b/g;
    const matches = normalizedLine.match(numRegex) || [];
    const numbers = matches.map(n => parseInt(n.replace(/,/g, ''))).filter(n => n > 0);
    
    if (numbers.length === 0) return 0;
    
    let qty = numbers[numbers.length - 1];
    
    // Handle carton conversion
    if (isCarton) {
        const multiplier = state.settings.cartonSizes[productCategory] || 1;
        qty = qty * multiplier;
    }
    
    return qty;
}

/**
 * Parses full exported WhatsApp chat txt. Extremely robust splitter.
 */
function parseDailyReportsText(text) {
    // Clean invisible Unicode LTR/RTL directional marks, isolates, and BOM added by iOS/Android WhatsApp exports
    const cleanText = stripInvisibleChars(text);

    // Splits messages with dates in DD/MM/YYYY, M/D/YY, word months, etc.
    const messageSplitRegex = /\r?\n(?=\[?(?:\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}|\d{1,2}[-\s](?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[-\s]\d{2,4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}[,\s]\s*\d{2,4})[, ]+\d{1,2}[:.]\d{2}(?:[:.]\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?\]?(?:\s*-\s*|\s*\]\s*))/i;
    const rawMessages = cleanText.split(messageSplitRegex);
    const results = [];
    state.lastParseSkipped = [];
    
    const metaRegex = /^\[?((?:\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}|\d{1,2}[-\s](?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[-\s]\d{2,4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}[,\s]\s*\d{2,4}))[, ]+(\d{1,2}[:.]\d{2}(?:[:.]\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)\]?(?:\s*-\s*|\s*\]\s*)([^:]+):\s*([\s\S]*)$/i;
    const reportSignalRegex = /\b(?:dsr|daily\s*sales\s*report|bottles?|btls?|bt|bot|jars?|sachets?|sch|sac|pouches?|pch|pkts?|packets?|loose|lse|horeca|route|beat|patis?|box(?:es)?|cartons?|ctns?|patiya)\b/i;
    
    rawMessages.forEach(msg => {
        const trimMsg = msg.trim();
        if (!trimMsg) return;
        
        const match = trimMsg.match(metaRegex);
        if (!match) {
            // Check if it's an isolated single DSR text block
            if (reportSignalRegex.test(trimMsg)) {
                parseSingleDsrBlock(trimMsg, null, null, results);
            }
            return;
        }
        
        const msgDateStr = match[1];
        const msgSender = match[3].replace(/^[~\s]+/, '').trim();
        const msgBody = match[4].trim();
        
        // Extract year from message date string to use as fallbackYear
        let fallbackYear = new Date().getFullYear();
        const yearMatch = msgDateStr.match(/\b\d{2,4}$/);
        if (yearMatch) {
            let y = yearMatch[0];
            fallbackYear = y.length === 2 ? 2000 + parseInt(y) : parseInt(y);
        }
        
        // Filter out non-sales chat messages (supports full names and abbreviations like btl/pch/lse/box)
        const beforeCount = results.length;
        if (reportSignalRegex.test(msgBody)) {
            parseSingleDsrBlock(msgBody, msgDateStr, msgSender, results, fallbackYear);
            if (results.length === beforeCount && /\d/.test(msgBody) && !/media omitted/i.test(msgBody)) {
                state.lastParseSkipped.push({ date: msgDateStr, sender: resolveRegisteredRepName(msgSender), reason: 'No product quantities or route matched', preview: msgBody.slice(0, 120) });
            }
        } else if (/\d/.test(msgBody) && msgBody.split('\n').length >= 3 && !/media omitted/i.test(msgBody)) {
            state.lastParseSkipped.push({ date: msgDateStr, sender: resolveRegisteredRepName(msgSender), reason: 'Missing sales/route keywords', preview: msgBody.slice(0, 120) });
        }
    });
    
    return results;
}

function parseSingleDsrBlock(bodyText, fallbackDateStr, fallbackSender, resultsArray, fallbackYear = null) {
    const lines = bodyText.split('\n');
    
    let date = parseDateString(fallbackDateStr, fallbackYear);
    
    // Resolve fallback sender if it maps to a name
    let sender = (fallbackSender || 'Unknown SR').replace(/^[~\s]+/, '').trim() || 'Unknown SR';
    const mappedSender = lookupPhoneMapping(sender);
    if (mappedSender) {
        sender = mappedSender;
    }
    
    let beat = 'General Route';
    let distributor = '';
    let bottles = 0;
    let pouches = 0;
    let loose = 0;
    let reportedValue = 0;
    let hasSalesData = false;
    
    lines.forEach(line => {
        const cleanLine = cleanLineForParsing(line);
        if (!cleanLine) return;
        
        const lowerLine = cleanLine.toLowerCase();
        
        // Parse metadata inside DSR (avoid removing delimiters inside date/name/beat)
        if (/\bdate\b/i.test(cleanLine)) {
            const dateVal = cleanLine.replace(/\bdate\b/i, '').replace(/^[\s.:=\/-]+/g, '').trim();
            const parsed = parseDateString(dateVal, fallbackYear);
            if (parsed) date = parsed;
        }
        else if (lowerLine.includes('distributor')) {
            const distVal = cleanLine.replace(/distributor[s]?/i, '').replace(/\bname\b/i, '').replace(/^[\s.:=\/-]+/g, '').replace(/\s+\)/g, ')').trim();
            if (distVal) distributor = distVal.replace(/\b\w/g, c => c.toUpperCase());
        }
        else if (
            /\b(?:sales\s*rep(?:resentative)?|sr\s*name|rep\s*name|salesman|executive)\b/i.test(cleanLine) ||
            (/\bname\b/i.test(cleanLine) && !/\b(?:shop|party|firm|outlet|store|customer|client|dealer|retailer|area|beat|route|company|city|hotel|cafe)\b/i.test(cleanLine)) ||
            /^\s*(?:sr|rep)\s*[:=-]/i.test(cleanLine)
        ) {
            const nameVal = cleanLine
                .replace(/\b(?:sales\s*rep(?:resentative)?|salesman|executive|sr|rep|name)\b/gi, '')
                .replace(/^[\s.:=\/-]+/g, '')
                .trim();
            if (nameVal && nameVal.length > 1) {
                const mappedName = lookupPhoneMapping(nameVal);
                if (mappedName) {
                    sender = mappedName;
                } else {
                    sender = nameVal.replace(/\b\w/g, c => c.toUpperCase());
                }
            }
        }
        else if (lowerLine.includes('route') || lowerLine.includes('area') || lowerLine.includes('beat')) {
            const beatVal = cleanLine.replace(/\b(?:route|area|beat|or|name)\b/gi, '').replace(/^[\s.:=\/-]+/g, '').replace(/\s+\)/g, ')').trim();
            if (beatVal) beat = beatVal.replace(/\b\w/g, c => c.toUpperCase());
        }
        else if (lowerLine.includes('value') || lowerLine.includes('amount')) {
            const valMatch = cleanLine.match(/\b\d[\d,]*(?:\.\d+)?\b/);
            if (valMatch) {
                reportedValue = parseFloat(valMatch[0].replace(/,/g, '')) || 0;
            }
        }
        
        // Parse Product Quantities
        const lineBottles = extractQtyFromLine(cleanLine, 'bottles');
        const linePouches = extractQtyFromLine(cleanLine, 'pouches');
        const lineLoose = extractQtyFromLine(cleanLine, 'loose');
        
        if (lineBottles > 0) { bottles += lineBottles; hasSalesData = true; }
        if (linePouches > 0) { pouches += linePouches; hasSalesData = true; }
        if (lineLoose > 0) { loose += lineLoose; hasSalesData = true; }
    });
    
    // Ensure we have a valid date
    if (!date) {
        const d = new Date();
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        date = `${y}-${m}-${day}`;
    }
    
    // Calculate total value based on current price config
    const value = (bottles * state.settings.prices.bottles) + 
                  (pouches * state.settings.prices.pouches) + 
                  (loose * state.settings.prices.loose);
                  
    // Resolve sender to registered SR name format if applicable
    sender = resolveRegisteredRepName(sender);
    
    if (hasSalesData || (bottles === 0 && pouches === 0 && loose === 0 && beat !== 'General Route')) {
        resultsArray.push({
            date,
            sender,
            beat,
            distributor: normalizeDistributorName(distributor) || 'Direct Retailer',
            bottles,
            pouches,
            loose,
            value,
            reportedValue,
            isValid: !!(date && sender && beat)
        });
    }
}

// ==========================================
// CALCULATIONS & STATISTICS ENGINE
// ==========================================

function filterReports(reports, dateRange, startDate, endDate) {
    if (dateRange === 'all') return reports;
    
    const now = new Date();
    let startLimit = null;
    let endLimit = null;
    
    if (dateRange === 'month') {
        startLimit = new Date(now.getFullYear(), now.getMonth(), 1);
        endLimit = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
    } else if (dateRange === 'week') {
        // Start of current week (Monday)
        const day = now.getDay();
        const diff = now.getDate() - day + (day === 0 ? -6 : 1);
        startLimit = new Date(now.setDate(diff));
        startLimit.setHours(0,0,0,0);
        endLimit = new Date(startLimit);
        endLimit.setDate(endLimit.getDate() + 6);
        endLimit.setHours(23,59,59,999);
    } else if (dateRange === 'custom') {
        if (startDate) {
            startLimit = new Date(startDate);
            startLimit.setHours(0,0,0,0);
        }
        if (endDate) {
            endLimit = new Date(endDate);
            endLimit.setHours(23,59,59,999);
        }
    }
    
    return reports.filter(r => {
        const d = new Date(r.date);
        if (startLimit && d < startLimit) return false;
        if (endLimit && d > endLimit) return false;
        return true;
    });
}

function calculateWoWChange(reportsList = state.reports) {
    if (reportsList.length === 0) return { bottles: 0, pouches: 0, loose: 0, value: 0 };
    
    // Group reports into Monday-to-Sunday weeks
    const getWeekBoundaries = (dateStr) => {
        const d = new Date(dateStr);
        const day = d.getDay();
        const diff = d.getDate() - day + (day === 0 ? -6 : 1);
        const start = new Date(d.setDate(diff));
        start.setHours(0,0,0,0);
        const end = new Date(start);
        end.setDate(end.getDate() + 6);
        end.setHours(23,59,59,999);
        return { start, end };
    };
    
    // Find latest date in reports
    let latestDate = new Date(0);
    reportsList.forEach(r => {
        const d = new Date(r.date);
        if (d > latestDate) latestDate = d;
    });
    
    if (latestDate.getTime() === 0) return { bottles: 0, pouches: 0, loose: 0, value: 0 };
    
    const curWeek = getWeekBoundaries(latestDate);
    const prevWeekStart = new Date(curWeek.start);
    prevWeekStart.setDate(prevWeekStart.getDate() - 7);
    const prevWeekEnd = new Date(curWeek.end);
    prevWeekEnd.setDate(prevWeekEnd.getDate() - 7);
    
    let curWeekSales = { bottles: 0, pouches: 0, loose: 0, value: 0, reportedValue: 0 };
    let prevWeekSales = { bottles: 0, pouches: 0, loose: 0, value: 0, reportedValue: 0 };
    
    reportsList.forEach(r => {
        const d = new Date(r.date);
        if (d >= curWeek.start && d <= curWeek.end) {
            curWeekSales.bottles += r.bottles;
            curWeekSales.pouches += r.pouches;
            curWeekSales.loose += r.loose;
            curWeekSales.value += r.value;
            curWeekSales.reportedValue += r.reportedValue || 0;
        } else if (d >= prevWeekStart && d <= prevWeekEnd) {
            prevWeekSales.bottles += r.bottles;
            prevWeekSales.pouches += r.pouches;
            prevWeekSales.loose += r.loose;
            prevWeekSales.value += r.value;
            prevWeekSales.reportedValue += r.reportedValue || 0;
        }
    });
    
    const calculatePct = (curr, prev) => {
        if (prev === 0) return curr > 0 ? 100 : 0;
        return ((curr - prev) / prev) * 100;
    };
    
    return {
        bottles: calculatePct(curWeekSales.bottles, prevWeekSales.bottles),
        pouches: calculatePct(curWeekSales.pouches, prevWeekSales.pouches),
        loose: calculatePct(curWeekSales.loose, prevWeekSales.loose),
        value: calculatePct(curWeekSales.value, prevWeekSales.value),
        reportedValue: calculatePct(curWeekSales.reportedValue, prevWeekSales.reportedValue)
    };
}

// Group sales by calendars weeks for Wow Comparison selectors
function getAvailableWeeks() {
    const weeksMap = new Map();
    
    state.reports.forEach(r => {
        const d = new Date(r.date);
        const day = d.getDay();
        const diff = d.getDate() - day + (day === 0 ? -6 : 1);
        const start = new Date(d.setDate(diff));
        start.setHours(0,0,0,0);
        
        const end = new Date(start);
        end.setDate(end.getDate() + 6);
        
        const label = `${formatMinDate(start)} to ${formatMinDate(end)}`;
        const key = start.toISOString().substring(0, 10);
        
        weeksMap.set(key, { key, label, start, end });
    });
    
    // Sort reverse chronological
    return Array.from(weeksMap.values()).sort((a, b) => b.start - a.start);
}

function formatMinDate(d) {
    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return `${d.getDate()} ${months[d.getMonth()]}`;
}

// ==========================================
// UI & CONTROLLER HUB
// ==========================================

function initUI() {
    // 1. Tab Routing Event Listeners
    const navItems = document.querySelectorAll('.nav-item');
    navItems.forEach(item => {
        item.addEventListener('click', () => {
            const tab = item.getAttribute('data-tab');
            switchTab(tab);
        });
    });
    
    // 2. Global Filters Listeners
    const filterRange = document.getElementById('filter-date-range');
    const customDateCtrls = document.getElementById('custom-date-ctrls');
    const startDateInput = document.getElementById('start-date');
    const endDateInput = document.getElementById('end-date');
    
    filterRange.addEventListener('change', () => {
        if (filterRange.value === 'custom') {
            customDateCtrls.classList.remove('hidden');
        } else {
            customDateCtrls.classList.add('hidden');
            updateDashboard();
        }
    });
    
    startDateInput.addEventListener('change', updateDashboard);
    endDateInput.addEventListener('change', updateDashboard);
    
    // Global filter listeners for Sales Rep and Month
    document.getElementById('filter-sales-rep').addEventListener('change', updateDashboard);
    document.getElementById('filter-month').addEventListener('change', updateDashboard);
    
    // Metric Selector in Dashboard Chart
    document.getElementById('overview-chart-metric').addEventListener('change', () => {
        updateDashboard();
    });
    
    // Metric Selector in Rep Comparison Chart
    document.getElementById('rep-comparison-chart-metric').addEventListener('change', () => {
        updateDashboard(); // Simply refresh dashboard to redraw with the new metric
    });
    
    // 3. File Dropzone & Uploader Setup
    const dropzone = document.getElementById('report-dropzone');
    const fileUploader = document.getElementById('file-uploader');
    const btnBrowse = document.getElementById('btn-browse-file');
    
    btnBrowse.addEventListener('click', () => fileUploader.click());
    
    fileUploader.addEventListener('change', (e) => {
        if (e.target.files.length > 0) {
            handleFileUpload(e.target.files[0]);
        }
    });
    
    dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('dragover');
    });
    
    dropzone.addEventListener('dragleave', () => {
        dropzone.classList.remove('dragover');
    });
    
    dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('dragover');
        if (e.dataTransfer.files.length > 0) {
            handleFileUpload(e.dataTransfer.files[0]);
        }
    });
    
    // Save/Discard parsed previews buttons
    document.getElementById('btn-clear-preview').addEventListener('click', discardPreview);
    document.getElementById('btn-save-all-parsed').addEventListener('click', savePreviewToDb);
    const btnClearBottom = document.getElementById('btn-clear-preview-bottom');
    if (btnClearBottom) btnClearBottom.addEventListener('click', discardPreview);
    const btnSaveBottom = document.getElementById('btn-save-all-parsed-bottom');
    if (btnSaveBottom) btnSaveBottom.addEventListener('click', savePreviewToDb);
    
    const btnParsePasted = document.getElementById('btn-parse-pasted-text');
    if (btnParsePasted) btnParsePasted.addEventListener('click', handlePasteTextExtract);
    
    // Modal actions
    document.getElementById('btn-modal-close').addEventListener('click', closeModal);
    document.getElementById('btn-edit-cancel').addEventListener('click', closeModal);
    document.getElementById('btn-edit-save').addEventListener('click', saveRecordEdits);
    
    // Rep Search
    document.getElementById('rep-search-input').addEventListener('input', renderRepsLeaderboard);
    
    // Distributor Search
    document.getElementById('dist-search-input').addEventListener('input', renderDistributorsLeaderboard);
    
    // WoW selectors
    document.getElementById('wow-week-a').addEventListener('change', updateWoWBeatComparison);
    document.getElementById('wow-week-b').addEventListener('change', updateWoWBeatComparison);
    
    // Settings pricing config
    document.getElementById('btn-save-prices').addEventListener('click', savePricesSetting);
    
    // Cloud configuration and sync listeners
    document.getElementById('btn-save-cloud-config').addEventListener('click', saveCloudConfigSetting);
    document.getElementById('btn-sync-cloud').addEventListener('click', syncCloudSubmissions);
    
    // Settings DB Tools
    document.getElementById('btn-generate-mock').addEventListener('click', generateMockData);
    document.getElementById('btn-export-json').addEventListener('click', exportDatabaseToJson);
    document.getElementById('btn-reset-db').addEventListener('click', resetApplicationDatabase);
    
    const btnDedupDb = document.getElementById('btn-dedup-db');
    if (btnDedupDb) btnDedupDb.addEventListener('click', () => deduplicateDatabaseRecords(false));
    
    const btnRepCleanDups = document.getElementById('btn-rep-clean-dups');
    if (btnRepCleanDups) btnRepCleanDups.addEventListener('click', () => deduplicateDatabaseRecords(false));
    
    // Settings Phone Mappings Master Form
    document.getElementById('phone-mapping-form').addEventListener('submit', handlePhoneMappingSubmit);
    const btnRematchReports = document.getElementById('btn-rematch-reports');
    if (btnRematchReports) btnRematchReports.addEventListener('click', rematchSavedReportsWithMappings);
    
    const previewSearch = document.getElementById('preview-search-input');
    if (previewSearch) previewSearch.addEventListener('input', () => renderParsedPreviewTable());
    
    // Settings Sales Reps Registry Management
    document.getElementById('add-rep-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const input = document.getElementById('reg-rep-name');
        const name = stripInvisibleChars(input.value).replace(/\s+/g, ' ').trim();
        if (!name) return;
        
        if (isRepInRegistry(name)) {
            alert('This representative is already in the registry!');
            return;
        }
        
        state.salesRepsList[name] = 'Active';
        saveSalesRepsListToDb().then(() => {
            updateDashboard();
            syncSingleRepToSupabase(name, 'Active', true);
            input.value = '';
        });
    });
    
    document.getElementById('btn-sync-reps-cloud').addEventListener('click', syncAllRepsToSupabase);
    
    // Calls & CRM Event Listeners
    const btnOpenAssign = document.getElementById('btn-open-assign-call');
    if (btnOpenAssign) btnOpenAssign.addEventListener('click', () => openAssignModal());

    const btnOpenSetTargets = document.getElementById('btn-open-set-targets');
    if (btnOpenSetTargets) btnOpenSetTargets.addEventListener('click', () => openSetTargetsModal());

    const btnSyncCalls = document.getElementById('btn-sync-calls-cloud');
    if (btnSyncCalls) btnSyncCalls.addEventListener('click', () => syncCloudCalls());

    const btnSaveAssigned = document.getElementById('btn-save-assigned-call');
    if (btnSaveAssigned) btnSaveAssigned.addEventListener('click', () => saveAssignedCall());

    const btnSaveFollowup = document.getElementById('btn-save-followup-update');
    if (btnSaveFollowup) btnSaveFollowup.addEventListener('click', () => saveFollowupUpdate());

    const btnSaveTarget = document.getElementById('btn-save-target');
    if (btnSaveTarget) btnSaveTarget.addEventListener('click', () => saveTarget());

    const followupCheck = document.getElementById('assign-call-followup-check');
    if (followupCheck) {
        followupCheck.addEventListener('change', () => {
            const container = document.getElementById('assign-followup-inputs');
            if (followupCheck.checked) container.classList.remove('hidden');
            else container.classList.add('hidden');
        });
    }

    const searchFilter = document.getElementById('call-filter-search');
    if (searchFilter) searchFilter.addEventListener('input', () => {
        state.callFilters.search = searchFilter.value.trim().toLowerCase();
        renderCallsTable();
    });

    const repFilter = document.getElementById('call-filter-rep');
    if (repFilter) repFilter.addEventListener('change', () => {
        state.callFilters.rep = repFilter.value;
        renderCallsTable();
    });

    const typeFilter = document.getElementById('call-filter-type');
    if (typeFilter) typeFilter.addEventListener('change', () => {
        state.callFilters.type = typeFilter.value;
        renderCallsTable();
    });

    const statusFilter = document.getElementById('call-filter-status');
    if (statusFilter) statusFilter.addEventListener('change', () => {
        state.callFilters.status = statusFilter.value;
        renderCallsTable();
    });

    const targetMonthSelect = document.getElementById('calls-target-month-select');
    if (targetMonthSelect) targetMonthSelect.addEventListener('change', () => {
        renderTargetsProgress();
    });

    // Refresh Insights button
    const btnRefresh = document.getElementById('btn-refresh-insights');
    if (btnRefresh) {
        btnRefresh.addEventListener('click', () => generateSmartInsights());
    }
    
    // Initialize Lucide Icons
    lucide.createIcons();
}

function switchTab(tabName) {
    state.currentTab = tabName;
    
    // Update navigation UI
    document.querySelectorAll('.nav-item').forEach(item => {
        if (item.getAttribute('data-tab') === tabName) {
            item.classList.add('active');
        } else {
            item.classList.remove('active');
        }
    });
    
    // Update panes UI
    document.querySelectorAll('.tab-pane').forEach(pane => {
        if (pane.id === `pane-${tabName}`) {
            pane.classList.add('active');
        } else {
            pane.classList.remove('active');
        }
    });
    
    // Update Tab Header text
    const titleText = {
        overview: 'Overview Dashboard',
        upload: 'Extract & Upload Hub',
        reps: 'Sales Representative Performance',
        distributors: 'Distributors Supply Hub',
        calls: 'Distributor Calls & CRM Hub',
        beats: 'Beat Week-on-Week Analysis',
        trends: 'Month-on-Month trends',
        insights: 'Sales Intelligence & Smart Insights',
        settings: 'Settings & Configurations'
    };
    
    document.getElementById('main-title').textContent = titleText[tabName] || 'Workspace';
    document.getElementById('tab-indicator').textContent = tabName.toUpperCase();
    
    // Hide global filters in tabs where it doesn't make sense (like upload, settings, insights, calls)
    const filters = document.getElementById('global-filters');
    if (tabName === 'upload' || tabName === 'settings' || tabName === 'insights' || tabName === 'calls') {
        filters.classList.add('hidden');
    } else {
        filters.classList.remove('hidden');
    }
    
    // Perform tab-specific refreshes
    if (tabName === 'overview') {
        updateDashboard();
    } else if (tabName === 'reps') {
        renderRepsLeaderboard();
    } else if (tabName === 'distributors') {
        renderDistributorsLeaderboard();
    } else if (tabName === 'calls') {
        renderCallsHub();
    } else if (tabName === 'beats') {
        renderBeatsWoWFilters();
    } else if (tabName === 'trends') {
        renderMoMTrends();
    } else if (tabName === 'insights') {
        generateSmartInsights();
    }
}

// ==========================================
// FILE HANDLER & PREVIEW RENDER
// ==========================================

function handleFileUpload(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
        const text = e.target.result;
        const parsed = parseDailyReportsText(text);
        
        if (parsed.length === 0) {
            alert('No sales reports could be extracted from this text file. Please ensure the file has daily sales report format details.');
            return;
        }
        
        state.parsedPreview = parsed;
        renderParsedPreviewTable();
    };
    reader.readAsText(file);
}

function renderParsedPreviewTable() {
    const container = document.getElementById('parsed-records-container');
    const previewSection = document.getElementById('preview-section');
    const countSpan = document.getElementById('parsed-count');
    const repSummaryBox = document.getElementById('preview-rep-summary');
    const searchEl = document.getElementById('preview-search-input');
    const query = searchEl ? searchEl.value.trim().toLowerCase() : '';
    
    countSpan.textContent = state.parsedPreview.length;
    container.innerHTML = '';
    
    const unregisteredSenders = new Set();
    const repCounts = new Map();

    state.parsedPreview.forEach((rec, idx) => {
        const resolvedName = resolveRegisteredRepName(rec.sender);
        const isRegistered = isRepInRegistry(resolvedName);
        if (!isRegistered && resolvedName && resolvedName.toLowerCase() !== 'unknown sr') {
            unregisteredSenders.add(resolvedName);
        }
        repCounts.set(resolvedName, (repCounts.get(resolvedName) || 0) + 1);

        if (query) {
            const hay = `${rec.sender} ${resolvedName} ${rec.date} ${rec.beat} ${rec.distributor}`.toLowerCase();
            if (!hay.includes(query)) return;
        }

        const div = document.createElement('div');
        div.className = `preview-record-item ${rec.isValid ? '' : 'invalid'}`;

        // Compute individual valuation
        const recVal = (rec.bottles * state.settings.prices.bottles) + 
                       (rec.pouches * state.settings.prices.pouches) + 
                       (rec.loose * state.settings.prices.loose);
        
        div.innerHTML = `
            <div class="preview-record-header">
                <span class="preview-record-title">${resolvedName} ${resolvedName !== rec.sender ? `<small style="color: var(--text-muted); font-weight: 400;">(${rec.sender})</small>` : ''} &mdash; ${rec.date} ${!isRegistered ? '<span style="font-size: 0.7rem; background: rgba(245,158,11,0.18); color: #f59e0b; padding: 2px 6px; border-radius: 6px; margin-left: 4px;">Unregistered Rep</span>' : ''}</span>
                <div style="display: flex; gap: 0.5rem; align-items: center;">
                    <span class="preview-record-badge ${rec.isValid ? 'badge-success' : 'btn-danger'}" style="padding: 0.15rem 0.4rem;">
                        ${rec.isValid ? 'Valid' : 'Incomplete'}
                    </span>
                    <button class="btn btn-secondary btn-sm" onclick="openEditRecordModal(${idx})" style="padding: 0.15rem 0.4rem;">
                        <i data-lucide="edit-3" style="width: 14px; height: 14px;"></i> Edit
                    </button>
                    <button class="btn btn-danger btn-sm" onclick="deleteParsedPreviewItem(${idx})" style="padding: 0.15rem 0.4rem;">
                        <i data-lucide="trash-2" style="width: 14px; height: 14px;"></i>
                    </button>
                </div>
            </div>
            <div class="preview-record-grid">
                <div><span style="color: var(--text-muted); font-size: 0.75rem;">Beat:</span> <strong style="font-size: 0.85rem;">${rec.beat}</strong></div>
                <div><span style="color: var(--text-muted); font-size: 0.75rem;">Bottles:</span> <strong>${rec.bottles}</strong></div>
                <div><span style="color: var(--text-muted); font-size: 0.75rem;">Pouches:</span> <strong>${rec.pouches}</strong></div>
                <div><span style="color: var(--text-muted); font-size: 0.75rem;">Loose:</span> <strong>${rec.loose}</strong></div>
            </div>
            <div style="font-size: 0.75rem; color: var(--text-muted); margin-top: 0.25rem;">
                Distributor: <strong>${rec.distributor || 'Direct'}</strong> | Estimated Value: <strong class="text-emerald">₹${recVal.toFixed(2)}</strong>
            </div>
        `;
        container.appendChild(div);
    });

    if (repSummaryBox) {
        const sortedCounts = Array.from(repCounts.entries()).sort((a, b) => b[1] - a[1]);
        let pillsHtml = `<button class="btn btn-sm ${!query ? 'btn-primary' : 'btn-secondary'}" data-rep-filter="" style="font-size: 0.725rem; padding: 2px 8px;">All (${state.parsedPreview.length})</button>`;
        sortedCounts.forEach(([repName, cnt]) => {
            const safeRep = repName.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
            const isActive = query && repName.toLowerCase() === query;
            pillsHtml += `<button class="btn btn-sm ${isActive ? 'btn-primary' : 'btn-secondary'}" data-rep-filter="${safeRep}" style="font-size: 0.725rem; padding: 2px 8px;">${repName}: <strong>${cnt}</strong></button>`;
        });
        repSummaryBox.innerHTML = pillsHtml;
        repSummaryBox.querySelectorAll('button[data-rep-filter]').forEach(btn => {
            btn.addEventListener('click', () => {
                if (searchEl) searchEl.value = btn.getAttribute('data-rep-filter');
                renderParsedPreviewTable();
            });
        });
    }
    
    previewSection.classList.remove('hidden');
    
    // Set warning banner if there are invalid records or unregistered senders
    const alertBox = document.getElementById('preview-alert-container');
    const invalidCount = state.parsedPreview.filter(r => !r.isValid).length;
    let alertHtml = '';

    if (unregisteredSenders.size > 0) {
        const unregList = Array.from(unregisteredSenders);
        alertHtml += `
            <div class="alert-banner alert-banner-warning" style="margin-bottom: 0.75rem; display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap;">
                <div style="display: flex; align-items: center; gap: 0.5rem;">
                    <i data-lucide="user-plus" style="flex-shrink:0;"></i>
                    <div>
                        <strong>New / Unregistered Sender(s) Detected:</strong> ${unregList.map(n => `<code>${n}</code>`).join(', ')}.
                        <div style="font-size: 0.8rem; opacity: 0.9;">Reps must be in your Sales Rep Registry to appear on the Dashboard Bar Chart and Sales Rep Hub.</div>
                    </div>
                </div>
                <button class="btn btn-primary btn-sm" onclick="registerPreviewSenders()" style="white-space: nowrap;">
                    + Add to Sales Reps Registry
                </button>
            </div>
        `;
    }
    
    if (invalidCount > 0) {
        alertHtml += `
            <div class="alert-banner alert-banner-warning" style="margin-bottom: 0.75rem;">
                <i data-lucide="alert-triangle" style="flex-shrink:0;"></i>
                <div>
                    <strong>Attention:</strong> There are <strong>${invalidCount}</strong> records missing critical fields (like Date, Beat, or Rep Name). We have set fallback defaults. Please click the <strong>Edit</strong> button on those items to fix details before saving.
                </div>
            </div>
        `;
    }

    if (state.lastParseSkipped && state.lastParseSkipped.length > 0) {
        const skippedSlice = state.lastParseSkipped.slice(-6);
        const skippedRows = skippedSlice.map(s => `<li style="margin-top: 2px;"><strong>${s.sender}</strong> (${s.date}) &mdash; <em>${s.reason}</em>: <code>${s.preview.replace(/</g, '&lt;').replace(/\n/g, ' ')}</code></li>`).join('');
        alertHtml += `
            <details style="margin-bottom: 0.75rem; padding: 0.65rem 0.9rem; border-radius: 8px; background: rgba(148, 163, 184, 0.08); border: 1px solid rgba(148, 163, 184, 0.2); font-size: 0.8rem;">
                <summary style="cursor: pointer; font-weight: 600; color: var(--text-secondary);">
                    ${state.lastParseSkipped.length} multi-line / numeric chat message(s) did not match DSR format (Click to inspect)
                </summary>
                <ul style="margin: 0.5rem 0 0 1.2rem; padding: 0; color: var(--text-muted);">${skippedRows}</ul>
            </details>
        `;
    }
    
    alertBox.innerHTML = alertHtml;
    
    lucide.createIcons();
    // Show badge next to upload tab
    document.getElementById('pending-badge').classList.remove('hidden');
}

window.registerPreviewSenders = function() {
    let added = [];
    state.parsedPreview.forEach(rec => {
        const resolved = resolveRegisteredRepName(rec.sender);
        if (ensureRepRegisteredInList(resolved, 'Active')) {
            added.push(resolved);
        }
    });
    if (added.length > 0) {
        saveSalesRepsListToDb().then(() => {
            added.forEach(name => syncSingleRepToSupabase(name, 'Active'));
            renderParsedPreviewTable();
            updateDashboard();
            alert(`Added ${added.join(', ')} to Sales Representatives Registry!`);
        });
    }
};

window.deleteParsedPreviewItem = function(idx) {
    state.parsedPreview.splice(idx, 1);
    if (state.parsedPreview.length === 0) {
        discardPreview();
    } else {
        renderParsedPreviewTable();
    }
};

function discardPreview() {
    state.parsedPreview = [];
    document.getElementById('preview-section').classList.add('hidden');
    document.getElementById('pending-badge').classList.add('hidden');
    document.getElementById('file-uploader').value = '';
}

function handlePasteTextExtract() {
    const textarea = document.getElementById('paste-dsr-input');
    if (!textarea) return;
    const text = textarea.value.trim();
    if (!text) {
        alert('Please paste a WhatsApp DSR message first.');
        return;
    }

    const parsed = parseDailyReportsText(text);
    if (parsed.length === 0) {
        alert('No sales report could be extracted from the pasted text. Please check that it contains quantities or route details.');
        return;
    }

    state.parsedPreview = parsed;
    renderParsedPreviewTable();
    textarea.value = '';
}

function savePreviewToDb() {
    if (state.parsedPreview.length === 0) return;
    
    // Check if there are unregistered rep names so they aren't hidden on Dashboard / Sales Rep Hub
    const unregisteredNames = [...new Set(
        state.parsedPreview
            .map(r => resolveRegisteredRepName(r.sender))
            .filter(name => name && name.toLowerCase() !== 'unknown sr' && !isRepInRegistry(name))
    )].filter(name => {
        const digitsOnly = name.replace(/[^\d]/g, '');
        return !(digitsOnly.length >= 10 && digitsOnly.length === name.replace(/[\s+\-()]/g, '').length);
    });

    let newlyRegistered = [];
    if (unregisteredNames.length > 0) {
        const shouldReg = confirm(
            `New Sales Rep(s) found in these reports:\n${unregisteredNames.join(', ')}\n\n` +
            `Click OK to automatically add them to your Sales Representatives Registry so their data appears on the Overview Dashboard and Sales Rep Hub.`
        );
        if (shouldReg) {
            unregisteredNames.forEach(n => {
                if (ensureRepRegisteredInList(n, 'Active')) {
                    newlyRegistered.push(n);
                }
            });
        }
    }

    // Deduplicate against state.reports AND within preview batch (also upgrade any stale 'Unknown SR' entries)
    const uniqueToSave = [];
    let skippedDuplicates = 0;
    let upgradedCount = 0;
    const seenPreview = new Set();
    
    state.parsedPreview.forEach(rec => {
        const resolvedSender = resolveRegisteredRepName(rec.sender);
        rec.sender = resolvedSender;
        const senderNorm = resolvedSender.trim().toLowerCase();
        const beatNorm = (rec.beat || '').trim().toLowerCase();
        const distNorm = normalizeDistributorName(rec.distributor || '').trim().toLowerCase();
        const dateNorm = (rec.date || '').trim();
        const b = parseInt(rec.bottles) || 0;
        const p = parseInt(rec.pouches) || 0;
        const l = parseInt(rec.loose) || 0;
        
        const previewKey = `${dateNorm}|${senderNorm}|${beatNorm}|${distNorm}|${b}|${p}|${l}`;
        
        // Check duplicate within the same uploaded file
        if (seenPreview.has(previewKey)) {
            skippedDuplicates++;
            return;
        }
        seenPreview.add(previewKey);
        
        // Check if identical record already exists in database
        const alreadyExists = state.reports.some(old => {
            const oldSender = resolveRegisteredRepName(old.sender).trim().toLowerCase();
            const oldBeat = (old.beat || '').trim().toLowerCase();
            const oldDist = normalizeDistributorName(old.distributor || '').trim().toLowerCase();
            const oldDate = (old.date || '').trim();
            const oldB = parseInt(old.bottles) || 0;
            const oldP = parseInt(old.pouches) || 0;
            const oldL = parseInt(old.loose) || 0;
            
            return oldDate === dateNorm &&
                   oldSender === senderNorm &&
                   oldBeat === beatNorm &&
                   oldDist === distNorm &&
                   oldB === b &&
                   oldP === p &&
                   oldL === l;
        });
        
        if (alreadyExists) {
            skippedDuplicates++;
        } else {
            // Check if a stale 'Unknown SR' record exists for this exact date/distributor/quantities
            const staleUnknown = senderNorm !== 'unknown sr' ? state.reports.find(old => {
                const oldSender = resolveRegisteredRepName(old.sender).trim().toLowerCase();
                const oldDist = normalizeDistributorName(old.distributor || '').trim().toLowerCase();
                const oldDate = (old.date || '').trim();
                const oldB = parseInt(old.bottles) || 0;
                const oldP = parseInt(old.pouches) || 0;
                const oldL = parseInt(old.loose) || 0;
                return oldSender === 'unknown sr' && oldDate === dateNorm && oldDist === distNorm && oldB === b && oldP === p && oldL === l;
            }) : null;

            if (staleUnknown) {
                upgradedCount++;
                uniqueToSave.push(Object.assign({}, rec, { id: staleUnknown.id }));
            } else {
                uniqueToSave.push(rec);
            }
        }
    });
    
    const regPromise = newlyRegistered.length > 0
        ? saveSalesRepsListToDb().then(() => {
            newlyRegistered.forEach(n => syncSingleRepToSupabase(n, 'Active'));
        })
        : Promise.resolve();

    if (uniqueToSave.length === 0) {
        regPromise.then(() => {
            updateDashboard();
            renderRepsLeaderboard();
            alert(`All ${state.parsedPreview.length} records in this batch already exist in your database.` +
                  (newlyRegistered.length > 0 ? `\n\nAdded ${newlyRegistered.join(', ')} to Sales Rep Registry so existing data now displays!` : '\n\nNo duplicate records were added.'));
            discardPreview();
        });
        return;
    }
    
    regPromise
        .then(() => saveReportsToDb(uniqueToSave))
        .then(() => {
            const count = uniqueToSave.length;
            const repSavedCounts = {};
            uniqueToSave.forEach(r => {
                const k = resolveRegisteredRepName(r.sender);
                repSavedCounts[k] = (repSavedCounts[k] || 0) + 1;
            });
            const repSummaryStr = Object.entries(repSavedCounts)
                .map(([k, v]) => `• ${k}: ${v}`)
                .join('\n');

            discardPreview();
            let msg = `Successfully saved ${count} new report(s) to database!\n\nSaved by Rep:\n${repSummaryStr}`;
            if (newlyRegistered.length > 0) {
                msg += `\n\nRegistered new rep(s): ${newlyRegistered.join(', ')}.`;
            }
            if (skippedDuplicates > 0) {
                msg += `\n\n(${skippedDuplicates} duplicate records already present in the database were automatically skipped).`;
            }
            renderRepsLeaderboard();
            alert(msg);
            switchTab('overview');
        })
        .catch(err => {
            alert('Failed to save records: ' + err);
        });
}

// Modal handling
window.openEditRecordModal = function(idx) {
    const rec = state.parsedPreview[idx];
    document.getElementById('edit-rec-index').value = idx;
    document.getElementById('edit-rec-date').value = rec.date;
    document.getElementById('edit-rec-sender').value = rec.sender;
    document.getElementById('edit-rec-beat').value = rec.beat;
    document.getElementById('edit-rec-distributor').value = rec.distributor;
    document.getElementById('edit-rec-bottles').value = rec.bottles;
    document.getElementById('edit-rec-pouches').value = rec.pouches;
    document.getElementById('edit-rec-loose').value = rec.loose;
    document.getElementById('edit-rec-reported-value').value = rec.reportedValue || 0;
    
    document.getElementById('edit-record-modal').classList.add('active');
};

function closeModal() {
    document.getElementById('edit-record-modal').classList.remove('active');
}

function saveRecordEdits(e) {
    e.preventDefault();
    const idx = parseInt(document.getElementById('edit-rec-index').value);
    if (isNaN(idx)) return;
    
    const edited = {
        date: document.getElementById('edit-rec-date').value,
        sender: document.getElementById('edit-rec-sender').value.trim(),
        beat: document.getElementById('edit-rec-beat').value.trim(),
        distributor: document.getElementById('edit-rec-distributor').value.trim(),
        bottles: parseInt(document.getElementById('edit-rec-bottles').value) || 0,
        pouches: parseInt(document.getElementById('edit-rec-pouches').value) || 0,
        loose: parseInt(document.getElementById('edit-rec-loose').value) || 0,
        reportedValue: parseFloat(document.getElementById('edit-rec-reported-value').value) || 0
    };
    
    // Validate
    edited.isValid = !!(edited.date && edited.sender && edited.beat);
    edited.value = (edited.bottles * state.settings.prices.bottles) + 
                   (edited.pouches * state.settings.prices.pouches) + 
                   (edited.loose * state.settings.prices.loose);
                   
    state.parsedPreview[idx] = edited;
    
    closeModal();
    renderParsedPreviewTable();
}

// ==========================================
// RENDER TAB: OVERVIEW DASHBOARD
// ==========================================

function updateDashboard() {
    const range = document.getElementById('filter-date-range').value;
    const start = document.getElementById('start-date').value;
    const end = document.getElementById('end-date').value;
    const selectedRep = document.getElementById('filter-sales-rep').value;
    const selectedMonth = document.getElementById('filter-month').value;
    
    let filtered = filterReports(state.reports, range, start, end);
    
    // Apply sales rep filter (with defensive name resolution)
    if (selectedRep !== 'all') {
        filtered = filtered.filter(r => resolveRegisteredRepName(r.sender) === selectedRep);
    }
    // Apply Month filter
    if (selectedMonth !== 'all') {
        filtered = filtered.filter(r => r.date && r.date.startsWith(selectedMonth));
    }
    
    // Sum stats
    let totalBottles = 0;
    let totalPouches = 0;
    let totalLoose = 0;
    let totalValue = 0;
    let totalReportedValue = 0;
    
    filtered.forEach(r => {
        totalBottles += r.bottles;
        totalPouches += r.pouches;
        totalLoose += r.loose;
        totalValue += r.value;
        totalReportedValue += r.reportedValue || 0;
    });
    
    // Update counters in UI
    document.getElementById('stat-total-value').textContent = `₹${totalValue.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    
    const reportedEl = document.getElementById('stat-reported-value');
    if (reportedEl) {
        reportedEl.textContent = `₹${totalReportedValue.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    
    const diff = totalValue - totalReportedValue;
    const diffLabel = document.getElementById('stat-discrepancy-label');
    if (diffLabel) {
        if (Math.abs(diff) > 0.01) {
            diffLabel.textContent = `Discrepancy: ₹${diff.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
            diffLabel.style.color = '#ef4444'; // Red color for discrepancy
        } else {
            diffLabel.textContent = `Match: No Discrepancy`;
            diffLabel.style.color = '#10b981'; // Green color for matching
        }
    }
    
    document.getElementById('stat-total-bottles').textContent = totalBottles.toLocaleString('en-IN');
    document.getElementById('stat-total-pouches').textContent = totalPouches.toLocaleString('en-IN');
    document.getElementById('stat-total-loose').textContent = totalLoose.toLocaleString('en-IN');
    
    // Filter WoW reports by sales rep
    let wowReports = state.reports;
    if (selectedRep !== 'all') {
        wowReports = wowReports.filter(r => resolveRegisteredRepName(r.sender) === selectedRep);
    }
    
    // Calculate WoW indicators
    const wow = calculateWoWChange(wowReports);
    updateWoWIndicator(document.getElementById('value-trend'), wow.value);
    
    const reportedTrendEl = document.getElementById('reported-value-trend');
    if (reportedTrendEl) {
        updateWoWIndicator(reportedTrendEl, wow.reportedValue);
    }
    
    updateWoWIndicator(document.getElementById('bottles-trend'), wow.bottles);
    updateWoWIndicator(document.getElementById('pouches-trend'), wow.pouches);
    updateWoWIndicator(document.getElementById('loose-trend'), wow.loose);
    
    // Render charts (Sales Rep Leaderboard doughnut chart is removed)
    renderSalesTrendChart(filtered);
    renderRepComparisonChart(filtered);
    
    // Render recent reports table (safely guarded)
    renderRecentReportsTable(filtered);
}

function populateFilterDropdowns() {
    const repSelect = document.getElementById('filter-sales-rep');
    const monthSelect = document.getElementById('filter-month');
    if (!repSelect || !monthSelect) return;
    
    const currentRep = repSelect.value;
    const currentMonth = monthSelect.value;
    
    // 1. Populate Sales Reps dynamically from registry
    const REGISTERED_REPS = Object.keys(state.salesRepsList).sort();
    
    repSelect.innerHTML = '<option value="all">All Sales Reps</option>';
    REGISTERED_REPS.forEach(rep => {
        const opt = document.createElement('option');
        opt.value = rep;
        opt.textContent = rep;
        if (rep === currentRep) opt.selected = true;
        repSelect.appendChild(opt);
    });
    
    // 2. Populate Months dynamically based on reports dates
    const monthsSet = new Set();
    state.reports.forEach(r => {
        if (r.date && r.date.length >= 7) {
            const monthKey = r.date.substring(0, 7); // e.g. "2026-07"
            monthsSet.add(monthKey);
        }
    });
    
    const sortedMonths = Array.from(monthsSet).sort().reverse();
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    
    monthSelect.innerHTML = '<option value="all">All Months</option>';
    sortedMonths.forEach(m => {
        const parts = m.split('-');
        const year = parts[0];
        const monthIdx = parseInt(parts[1]) - 1;
        const label = `${monthNames[monthIdx]} ${year}`;
        
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = label;
        if (m === currentMonth) opt.selected = true;
        monthSelect.appendChild(opt);
    });

    // 3. Populate Calls Rep Filter & Modals Dropdowns
    const callRepFilter = document.getElementById('call-filter-rep');
    const assignRepSelect = document.getElementById('assign-call-rep');
    const targetRepSelect = document.getElementById('target-rep-select');

    if (callRepFilter) {
        const cur = callRepFilter.value;
        callRepFilter.innerHTML = '<option value="all">All Callers / Reps</option><option value="Head Office">Head Office</option>';
        REGISTERED_REPS.forEach(rep => {
            const opt = document.createElement('option');
            opt.value = rep;
            opt.textContent = rep;
            if (rep === cur) opt.selected = true;
            callRepFilter.appendChild(opt);
        });
    }

    if (assignRepSelect) {
        const cur = assignRepSelect.value;
        assignRepSelect.innerHTML = '<option value="Head Office">Head Office (Management)</option>';
        REGISTERED_REPS.forEach(rep => {
            const opt = document.createElement('option');
            opt.value = rep;
            opt.textContent = rep;
            if (rep === cur) opt.selected = true;
            assignRepSelect.appendChild(opt);
        });
    }

    if (targetRepSelect) {
        const cur = targetRepSelect.value;
        targetRepSelect.innerHTML = '';
        REGISTERED_REPS.forEach(rep => {
            const opt = document.createElement('option');
            opt.value = rep;
            opt.textContent = rep;
            if (rep === cur) opt.selected = true;
            targetRepSelect.appendChild(opt);
        });
    }

    // 4. Default Target Month Select to current month
    const targetMonthSelect = document.getElementById('calls-target-month-select');
    if (targetMonthSelect && !targetMonthSelect.value) {
        const d = new Date();
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        targetMonthSelect.value = `${y}-${m}`;
    }
}

function updateWoWIndicator(element, change) {
    if (change === 0) {
        element.className = 'stat-indicator trend-neutral';
        element.innerHTML = `<i data-lucide="minus"></i> <span>0% WoW change</span>`;
    } else if (change > 0) {
        element.className = 'stat-indicator trend-up';
        element.innerHTML = `<i data-lucide="trending-up"></i> <span>+${change.toFixed(1)}% WoW vs last week</span>`;
    } else {
        element.className = 'stat-indicator trend-down';
        element.innerHTML = `<i data-lucide="trending-down"></i> <span>${change.toFixed(1)}% WoW vs last week</span>`;
    }
    lucide.createIcons();
}

function renderSalesTrendChart(filteredData = state.reports) {
    const ctx = document.getElementById('chart-sales-trend').getContext('2d');
    const metric = document.getElementById('overview-chart-metric').value;
    
    if (state.charts.salesTrend) state.charts.salesTrend.destroy();
    
    // Group reports by date
    const dateMap = new Map();
    filteredData.forEach(r => {
        const dateKey = r.date;
        if (!dateMap.has(dateKey)) {
            dateMap.set(dateKey, { bottles: 0, pouches: 0, loose: 0, value: 0 });
        }
        const counts = dateMap.get(dateKey);
        counts.bottles += r.bottles;
        counts.pouches += r.pouches;
        counts.loose += r.loose;
        counts.value += r.value;
    });
    
    const dates = Array.from(dateMap.keys()).sort((a, b) => new Date(a) - new Date(b));
    
    const datasets = [];
    const colorBottles = '#06b6d4';
    const colorPouches = '#10b981';
    const colorLoose = '#8b5cf6';
    
    if (metric === 'volume') {
        const bottlesData = [];
        const pouchesData = [];
        const looseData = [];
        dates.forEach(d => {
            const counts = dateMap.get(d);
            bottlesData.push(counts.bottles);
            pouchesData.push(counts.pouches);
            looseData.push(counts.loose);
        });
        datasets.push(
            { label: 'Bottles', data: bottlesData, borderColor: colorBottles, backgroundColor: 'rgba(6, 182, 212, 0.1)', borderWidth: 2, tension: 0.3, fill: true },
            { label: 'Pouches', data: pouchesData, borderColor: colorPouches, backgroundColor: 'rgba(16, 185, 129, 0.1)', borderWidth: 2, tension: 0.3, fill: true },
            { label: 'Loose', data: looseData, borderColor: colorLoose, backgroundColor: 'rgba(139, 92, 246, 0.1)', borderWidth: 2, tension: 0.3, fill: true }
        );
    } else if (metric === 'value') {
        const bottlesRev = [];
        const pouchesRev = [];
        const looseRev = [];
        dates.forEach(d => {
            const counts = dateMap.get(d);
            bottlesRev.push(counts.bottles * state.settings.prices.bottles);
            pouchesRev.push(counts.pouches * state.settings.prices.pouches);
            looseRev.push(counts.loose * state.settings.prices.loose);
        });
        datasets.push(
            { label: 'Bottles Revenue', data: bottlesRev, borderColor: colorBottles, backgroundColor: 'rgba(6, 182, 212, 0.1)', borderWidth: 2, tension: 0.3, fill: true },
            { label: 'Pouches Revenue', data: pouchesRev, borderColor: colorPouches, backgroundColor: 'rgba(16, 185, 129, 0.1)', borderWidth: 2, tension: 0.3, fill: true },
            { label: 'Loose Revenue', data: looseRev, borderColor: colorLoose, backgroundColor: 'rgba(139, 92, 246, 0.1)', borderWidth: 2, tension: 0.3, fill: true }
        );
    } else if (metric === 'bottles') {
        const data = [];
        dates.forEach(d => data.push(dateMap.get(d).bottles));
        datasets.push({ label: 'Bottles Qty', data: data, borderColor: colorBottles, backgroundColor: 'rgba(6, 182, 212, 0.1)', borderWidth: 2, tension: 0.3, fill: true });
    } else if (metric === 'pouches') {
        const data = [];
        dates.forEach(d => data.push(dateMap.get(d).pouches));
        datasets.push({ label: 'Pouches Qty', data: data, borderColor: colorPouches, backgroundColor: 'rgba(16, 185, 129, 0.1)', borderWidth: 2, tension: 0.3, fill: true });
    } else if (metric === 'loose') {
        const data = [];
        dates.forEach(d => data.push(dateMap.get(d).loose));
        datasets.push({ label: 'Loose Qty', data: data, borderColor: colorLoose, backgroundColor: 'rgba(139, 92, 246, 0.1)', borderWidth: 2, tension: 0.3, fill: true });
    }
    
    // Format dates for line labels
    const formattedLabels = dates.map(d => {
        const parts = d.split('-');
        if (parts.length === 3) return `${parts[2]}/${parts[1]}`;
        return d;
    });
    
    state.charts.salesTrend = new Chart(ctx, {
        type: 'line',
        data: {
            labels: formattedLabels,
            datasets: datasets
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    position: 'top',
                    labels: { color: '#94a3b8', font: { family: 'Inter' } }
                }
            },
            scales: {
                x: {
                    grid: { color: 'rgba(255,255,255,0.04)' },
                    ticks: { color: '#64748b' }
                },
                y: {
                    grid: { color: 'rgba(255,255,255,0.04)' },
                    ticks: { color: '#64748b' }
                }
            }
        }
    });
}

function renderRepComparisonChart(filtered) {
    const metric = document.getElementById('rep-comparison-chart-metric').value || 'volume';
    
    // Get all registered Sales Representatives dynamically
    const REPS = Object.keys(state.salesRepsList).sort();
    
    // Group and sum
    const dataMap = {};
    REPS.forEach(rep => {
        dataMap[rep] = { bottles: 0, pouches: 0, loose: 0, valueB: 0, valueP: 0, valueL: 0 };
    });
    
    filtered.forEach(r => {
        const resolvedRep = resolveRegisteredRepName(r.sender);
        if (dataMap[resolvedRep]) {
            dataMap[resolvedRep].bottles += r.bottles;
            dataMap[resolvedRep].pouches += r.pouches;
            dataMap[resolvedRep].loose += r.loose;
            
            // Calculate pricing breakups
            dataMap[resolvedRep].valueB += r.bottles * state.settings.prices.bottles;
            dataMap[resolvedRep].valueP += r.pouches * state.settings.prices.pouches;
            dataMap[resolvedRep].valueL += r.loose * state.settings.prices.loose;
        }
    });
    
    const labels = REPS;
    let datasetBottles = [];
    let datasetPouches = [];
    let datasetLoose = [];
    
    if (metric === 'volume') {
        datasetBottles = REPS.map(rep => dataMap[rep].bottles);
        datasetPouches = REPS.map(rep => dataMap[rep].pouches);
        datasetLoose = REPS.map(rep => dataMap[rep].loose);
    } else {
        datasetBottles = REPS.map(rep => dataMap[rep].valueB);
        datasetPouches = REPS.map(rep => dataMap[rep].valueP);
        datasetLoose = REPS.map(rep => dataMap[rep].valueL);
    }
    
    const ctx = document.getElementById('chart-rep-comparison').getContext('2d');
    if (state.charts.repComparison) {
        state.charts.repComparison.destroy();
    }
    
    state.charts.repComparison = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: labels.map(name => name.split(' ')[0]), // Short names for x-axis
            datasets: [
                {
                    label: metric === 'volume' ? 'Bottles (Qty)' : 'Bottles (₹)',
                    data: datasetBottles,
                    backgroundColor: '#06b6d4',
                    borderRadius: 4
                },
                {
                    label: metric === 'volume' ? 'Pouches (Qty)' : 'Pouches (₹)',
                    data: datasetPouches,
                    backgroundColor: '#10b981',
                    borderRadius: 4
                },
                {
                    label: metric === 'volume' ? 'Loose (Qty)' : 'Loose (₹)',
                    data: datasetLoose,
                    backgroundColor: '#8b5cf6',
                    borderRadius: 4
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    position: 'top',
                    labels: { color: '#94a3b8', font: { family: 'Inter', size: 11 } }
                },
                tooltip: {
                    callbacks: {
                        label: function(context) {
                            let label = context.dataset.label || '';
                            if (label) label += ': ';
                            if (metric === 'volume') {
                                label += context.raw.toLocaleString('en-IN') + ' units';
                            } else {
                                label += '₹' + context.raw.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                            }
                            return label;
                        }
                    }
                }
            },
            scales: {
                x: {
                    stacked: true,
                    ticks: { color: '#64748b', font: { family: 'Inter', size: 10 } },
                    grid: { display: false }
                },
                y: {
                    stacked: true,
                    ticks: {
                        color: '#64748b',
                        font: { family: 'Inter', size: 10 },
                        callback: function(value) {
                            if (metric === 'volume') return value.toLocaleString('en-IN');
                            if (value >= 100000) return '₹' + (value / 100000).toFixed(1) + 'L';
                            if (value >= 1000) return '₹' + (value / 1000).toFixed(0) + 'k';
                            return '₹' + value;
                        }
                    },
                    grid: { color: 'rgba(255, 255, 255, 0.03)' }
                }
            }
        }
    });
}

function renderRepLeaderboardChart(filteredData = state.reports) {
    const ctx = document.getElementById('chart-rep-share').getContext('2d');
    if (state.charts.repShare) state.charts.repShare.destroy();
    
    const REGISTERED_REPS = Object.keys(state.salesRepsList).sort();
    
    // Calculate rep sales value strictly for the 6 registered reps
    const repMap = new Map();
    REGISTERED_REPS.forEach(rep => {
        repMap.set(rep, 0);
    });
    
    filteredData.forEach(r => {
        const resolvedRep = resolveRegisteredRepName(r.sender);
        if (repMap.has(resolvedRep)) {
            repMap.set(resolvedRep, repMap.get(resolvedRep) + r.value);
        }
    });
    
    // Only show reps that have non-zero sales, or keep all of them. Keeping non-zero sales is cleaner for a share doughnut chart!
    const sortedReps = Array.from(repMap.entries())
        .filter(r => r[1] > 0)
        .sort((a,b) => b[1] - a[1]);
    
    const labels = sortedReps.map(r => r[0]);
    const data = sortedReps.map(r => r[1]);
    
    const colors = [
        '#6366f1', '#06b6d4', '#10b981', '#8b5cf6', '#f59e0b', '#f43f5e', '#ec4899', '#14b8a6'
    ];
    
    state.charts.repShare = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: labels,
            datasets: [{
                data: data,
                backgroundColor: colors.slice(0, labels.length),
                borderWidth: 0
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: {
                    position: 'right',
                    labels: { color: '#94a3b8', boxWidth: 12, font: { family: 'Inter' } }
                }
            }
        }
    });
}

function renderRecentReportsTable(filteredData) {
    const tbody = document.querySelector('#dashboard-recent-table tbody');
    if (!tbody) return;
    tbody.innerHTML = '';
    
    const recent = [...filteredData].reverse().slice(0, 10);
    
    if (recent.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="9" style="text-align: center; color: var(--text-muted);">No reports match the selected filters.</td>
            </tr>
        `;
        return;
    }
    
    recent.forEach(r => {
        const tr = document.createElement('tr');
        const repVal = r.reportedValue || 0;
        const diff = repVal - r.value;
        const absDiff = Math.abs(diff);
        
        let discrepancyHtml = '';
        if (absDiff < 0.01) {
            discrepancyHtml = `<span class="text-emerald" style="display: inline-flex; align-items: center; gap: 0.25rem;"><i data-lucide="check" style="width: 14px; height: 14px;"></i> Match</span>`;
        } else {
            discrepancyHtml = `<span class="text-rose" style="display: inline-flex; align-items: center; gap: 0.25rem; font-weight: 600;"><i data-lucide="alert-circle" style="width: 14px; height: 14px;"></i> ₹${diff.toFixed(2)}</span>`;
        }
        
        tr.innerHTML = `
            <td>${r.date}</td>
            <td><span class="sr-link" onclick="viewRepFromLink('${r.sender}')">${r.sender}</span></td>
            <td>${r.beat}</td>
            <td>${r.bottles}</td>
            <td>${r.pouches}</td>
            <td>${r.loose}</td>
            <td class="text-indigo">₹${r.value.toFixed(2)}</td>
            <td class="text-cyan">₹${repVal.toFixed(2)}</td>
            <td>${discrepancyHtml}</td>
        `;
        tbody.appendChild(tr);
    });
    
    lucide.createIcons();
}

window.viewRepFromLink = function(name) {
    state.selectedRep = resolveRegisteredRepName(name);
    switchTab('reps');
};

// ==========================================
// RENDER TAB: SALES REP PERFORMANCE HUB
// ==========================================

function renderRepsLeaderboard() {
    const query = document.getElementById('rep-search-input').value.toLowerCase();
    const tbody = document.querySelector('#rep-leaderboard-table tbody');
    tbody.innerHTML = '';
    
    // Group records dynamically for registered reps
    const REGISTERED_REPS = Object.keys(state.salesRepsList).sort();
    
    const repMap = new Map();
    REGISTERED_REPS.forEach(rep => {
        repMap.set(rep, { bottles: 0, pouches: 0, loose: 0, value: 0, count: 0 });
    });
    
    const unregisteredMap = new Map();

    state.reports.forEach(r => {
        const resolvedSender = resolveRegisteredRepName(r.sender);
        if (repMap.has(resolvedSender)) {
            const data = repMap.get(resolvedSender);
            data.bottles += r.bottles;
            data.pouches += r.pouches;
            data.loose += r.loose;
            data.value += r.value;
            data.count++;
        } else if (resolvedSender) {
            if (!unregisteredMap.has(resolvedSender)) {
                unregisteredMap.set(resolvedSender, { count: 0, value: 0 });
            }
            const uData = unregisteredMap.get(resolvedSender);
            uData.count++;
            uData.value += r.value || 0;
        }
    });

    const bannerEl = document.getElementById('unregistered-reps-banner');
    if (bannerEl) {
        if (unregisteredMap.size > 0) {
            const repOptions = REGISTERED_REPS.map(rep => `<option value="${rep.replace(/"/g, '&quot;')}">${rep}</option>`).join('');
            let rowsHtml = '';
            let idx = 0;
            unregisteredMap.forEach((info, rawSender) => {
                const attrSender = rawSender.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
                const selectId = `reassign-select-${idx++}`;
                rowsHtml += `
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap; padding: 0.45rem 0; border-top: 1px solid rgba(245, 158, 11, 0.2);">
                        <div style="font-size: 0.825rem;">
                            <strong>${rawSender}</strong> &mdash; ${info.count} report(s), ₹${Math.round(info.value).toLocaleString('en-IN')}
                        </div>
                        <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
                            <button class="btn btn-primary btn-sm btn-quick-reg-sender" data-sender="${attrSender}" style="font-size: 0.75rem; padding: 0.25rem 0.6rem;">
                                + Add as New Rep
                            </button>
                            <select id="${selectId}" class="filter-select" style="font-size: 0.75rem; padding: 0.2rem 0.4rem;">
                                <option value="">Map to existing rep...</option>
                                ${repOptions}
                            </select>
                            <button class="btn btn-secondary btn-sm btn-link-sender" data-sender="${attrSender}" data-select="${selectId}" style="font-size: 0.75rem; padding: 0.25rem 0.6rem;">
                                Link
                            </button>
                        </div>
                    </div>
                `;
            });
            bannerEl.innerHTML = `
                <div class="alert-banner alert-banner-warning" style="flex-direction: column; align-items: stretch; gap: 0.4rem;">
                    <div style="display: flex; align-items: center; gap: 0.5rem;">
                        <i data-lucide="alert-triangle" style="flex-shrink: 0;"></i>
                        <strong>Hidden Reports Detected:</strong> Some saved reports belong to sender(s) not yet registered in your Sales Rep Registry (so they don't appear below):
                    </div>
                    ${rowsHtml}
                </div>
            `;
            bannerEl.querySelectorAll('.btn-quick-reg-sender').forEach(btn => {
                btn.addEventListener('click', () => quickRegisterUnregisteredSender(btn.getAttribute('data-sender')));
            });
            bannerEl.querySelectorAll('.btn-link-sender').forEach(btn => {
                btn.addEventListener('click', () => reassignSenderReports(btn.getAttribute('data-sender'), btn.getAttribute('data-select')));
            });
        } else {
            bannerEl.innerHTML = '';
        }
    }
    
    let sortedReps = Array.from(repMap.entries()).sort((a,b) => b[1].value - a[1].value);
    
    if (query) {
        sortedReps = sortedReps.filter(entry => entry[0].toLowerCase().includes(query));
    }
    
    if (sortedReps.length === 0) {
        tbody.innerHTML = `<tr><td colspan="2" style="text-align: center; color: var(--text-muted);">No reps found.</td></tr>`;
        return;
    }
    
    sortedReps.forEach(entry => {
        const name = entry[0];
        const val = entry[1].value;
        const tr = document.createElement('tr');
        tr.style.cursor = 'pointer';
        if (state.selectedRep === name) tr.style.backgroundColor = 'rgba(99,102,241,0.06)';
        
        tr.innerHTML = `
            <td><strong style="color: ${state.selectedRep === name ? 'var(--accent-indigo)' : 'var(--text-primary)'}">${name}</strong></td>
            <td style="text-align: right;" class="text-emerald">₹${val.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</td>
        `;
        
        tr.addEventListener('click', () => {
            selectRep(name);
            // Highlight row
            document.querySelectorAll('#rep-leaderboard-table tbody tr').forEach(r => r.style.backgroundColor = '');
            tr.style.backgroundColor = 'rgba(99,102,241,0.06)';
        });
        
        tbody.appendChild(tr);
    });
    
    // If a rep was previously selected (or is first time), render detail view safely
    const resolvedSelected = state.selectedRep ? resolveRegisteredRepName(state.selectedRep) : null;
    if (resolvedSelected && repMap.has(resolvedSelected)) {
        renderRepDetail(resolvedSelected, repMap.get(resolvedSelected));
    } else if (sortedReps.length > 0) {
        // Auto select first rep
        selectRep(sortedReps[0][0]);
    }
    lucide.createIcons();
}

function selectRep(name) {
    state.selectedRep = name;
    // Highlight list
    renderRepsLeaderboard();
}

function quickRegisterUnregisteredSender(rawSender) {
    if (!rawSender) return;
    if (!ensureRepRegisteredInList(rawSender, 'Active')) {
        state.salesRepsList[rawSender] = 'Active';
    }
    saveSalesRepsListToDb().then(() => {
        syncSingleRepToSupabase(rawSender, 'Active');
        state.selectedRep = resolveRegisteredRepName(rawSender);
        renderRepsLeaderboard();
        updateDashboard();
    });
}

function reassignSenderReports(fromSender, selectId) {
    const sel = document.getElementById(selectId);
    const targetRep = sel ? sel.value : '';
    if (!targetRep) {
        alert('Please choose an existing representative from the dropdown first.');
        return;
    }

    const digits = normalizePhone(fromSender);
    const isPhone = digits.length >= 10 && digits.length === fromSender.replace(/[\s+\-()]/g, '').length;

    const toUpdate = state.reports.filter(r => resolveRegisteredRepName(r.sender) === fromSender || r.sender === fromSender);
    const updatePromises = toUpdate.map(rec => {
        const updated = Object.assign({}, rec, { sender: targetRep });
        return saveReportsToDb([updated]);
    });

    Promise.all(updatePromises)
        .then(() => {
            if (isPhone) {
                state.phoneMappings[digits] = targetRep;
                return savePhoneMappingsToDb();
            }
        })
        .then(() => {
            state.selectedRep = targetRep;
            renderRepsLeaderboard();
            updateDashboard();
            alert(`Linked ${toUpdate.length} report(s) from "${fromSender}" to "${targetRep}".`);
        })
        .catch(err => alert('Failed to link reports: ' + err));
}

function renderRepDetail(name, summary) {
    document.getElementById('rep-detail-placeholder').classList.add('hidden');
    const content = document.getElementById('rep-detail-content');
    content.classList.remove('hidden');
    
    document.getElementById('detail-rep-name').textContent = name;
    document.getElementById('detail-rep-status').classList.remove('hidden');
    
    document.getElementById('detail-rep-revenue').textContent = `₹${summary.value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
    document.getElementById('detail-rep-bottles').textContent = summary.bottles.toLocaleString('en-IN');
    document.getElementById('detail-rep-pouches').textContent = summary.pouches.toLocaleString('en-IN');
    document.getElementById('detail-rep-loose').textContent = summary.loose.toLocaleString('en-IN');
    
    // History table
    const repReports = state.reports.filter(r => resolveRegisteredRepName(r.sender).trim().toLowerCase() === name.trim().toLowerCase()).reverse();
    const dbStatusEl = document.getElementById('rep-db-status');
    if (dbStatusEl) {
        const totalInDb = state.reports.length;
        const latestDate = totalInDb > 0 ? state.reports[totalInDb - 1].date : 'None';
        dbStatusEl.textContent = `Database status: ${totalInDb} saved report(s) total (Latest date: ${latestDate}) • Showing ${repReports.length} report(s) for ${name}`;
    }
    const tbody = document.querySelector('#rep-history-table tbody');
    tbody.innerHTML = '';
    
    repReports.forEach(r => {
        const tr = document.createElement('tr');
        const repVal = r.reportedValue || 0;
        const diff = repVal - r.value;
        const absDiff = Math.abs(diff);
        
        let discrepancyHtml = '';
        if (absDiff < 0.01) {
            discrepancyHtml = `<span class="text-emerald" style="font-weight: 500;">Match</span>`;
        } else {
            discrepancyHtml = `<span class="text-rose" style="font-weight: 600;">₹${diff.toFixed(2)}</span>`;
        }
        
        tr.innerHTML = `
            <td>${r.date}</td>
            <td><strong>${r.beat}</strong></td>
            <td>${r.distributor || 'Direct'}</td>
            <td>${r.bottles}</td>
            <td>${r.pouches}</td>
            <td>${r.loose}</td>
            <td class="text-indigo">₹${r.value.toFixed(2)}</td>
            <td class="text-cyan">₹${repVal.toFixed(2)}</td>
            <td>${discrepancyHtml}</td>
            <td style="text-align: center;">
                <button class="btn btn-danger btn-sm" onclick="deleteRepHistoryRecord(${r.id})" title="Delete this entry" style="padding: 0.2rem 0.4rem; font-size: 0.75rem;">
                    <i data-lucide="trash-2" style="width: 14px; height: 14px;"></i>
                </button>
            </td>
        `;
        tbody.appendChild(tr);
    });
    
    lucide.createIcons();
    
    // Rep Sales Trend Chart
    const ctx = document.getElementById('chart-rep-trend').getContext('2d');
    if (state.charts.repTrend) state.charts.repTrend.destroy();
    
    // Group reports chronologically
    const sortedReports = [...repReports].reverse();
    const dates = sortedReports.map(r => r.date);
    const revs = sortedReports.map(r => r.value);
    
    const formattedDates = dates.map(d => {
        const parts = d.split('-');
        return parts.length === 3 ? `${parts[2]}/${parts[1]}` : d;
    });
    
    state.charts.repTrend = new Chart(ctx, {
        type: 'line',
        data: {
            labels: formattedDates,
            datasets: [{
                label: 'Revenue (₹)',
                data: revs,
                borderColor: '#10b981',
                backgroundColor: 'rgba(16, 185, 129, 0.05)',
                borderWidth: 2,
                tension: 0.2,
                fill: true
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                x: { grid: { display: false }, ticks: { color: '#64748b', font: { size: 9 } } },
                y: { grid: { color: 'rgba(255,255,255,0.03)' }, ticks: { color: '#64748b', font: { size: 9 } } }
            }
        }
    });
}

// ==========================================
// RENDER TAB: BEAT WEEK-ON-WEEK ANALYSIS
// ==========================================

function renderBeatsWoWFilters() {
    const weeks = getAvailableWeeks();
    const weekASelect = document.getElementById('wow-week-a');
    const weekBSelect = document.getElementById('wow-week-b');
    
    weekASelect.innerHTML = '';
    weekBSelect.innerHTML = '';
    
    if (weeks.length < 2) {
        const option = document.createElement('option');
        option.text = 'Not enough weekly data';
        weekASelect.appendChild(option);
        weekBSelect.appendChild(option.cloneNode(true));
        return;
    }
    
    weeks.forEach((w, idx) => {
        const optA = document.createElement('option');
        optA.value = w.key;
        optA.text = w.label;
        // Default select Week A as 2nd latest week
        if (idx === 1) optA.selected = true;
        weekASelect.appendChild(optA);
        
        const optB = document.createElement('option');
        optB.value = w.key;
        optB.text = w.label;
        // Default select Week B as latest week
        if (idx === 0) optB.selected = true;
        weekBSelect.appendChild(optB);
    });
    
    updateWoWBeatComparison();
}

function updateWoWBeatComparison() {
    const weekAKey = document.getElementById('wow-week-a').value;
    const weekBKey = document.getElementById('wow-week-b').value;
    
    const weeks = getAvailableWeeks();
    const weekAObj = weeks.find(w => w.key === weekAKey);
    const weekBObj = weeks.find(w => w.key === weekBKey);
    
    if (!weekAObj || !weekBObj) return;
    
    // Update headers in table
    document.getElementById('col-week-a-header').textContent = `Week A (${formatMinDate(weekAObj.start)})`;
    document.getElementById('col-week-b-header').textContent = `Week B (${formatMinDate(weekBObj.start)})`;
    
    // Calculate Beat statistics for Week A and Week B
    const beatMap = new Map(); // beatName -> { srsA: Set, salesA: 0, srsB: Set, salesB: 0 }
    
    // Get unique beats in both weeks
    state.reports.forEach(r => {
        const d = new Date(r.date);
        
        if (!beatMap.has(r.beat)) {
            beatMap.set(r.beat, { srsA: new Set(), salesA: 0, srsB: new Set(), salesB: 0 });
        }
        
        const data = beatMap.get(r.beat);
        
        if (d >= weekAObj.start && d <= weekAObj.end) {
            data.srsA.add(r.sender);
            data.salesA += r.value;
        } else if (d >= weekBObj.start && d <= weekBObj.end) {
            data.srsB.add(r.sender);
            data.salesB += r.value;
        }
    });
    
    // Render WoW Table
    const tbody = document.querySelector('#beat-wow-table tbody');
    tbody.innerHTML = '';
    
    const beatsList = Array.from(beatMap.entries())
        .filter(b => b[1].salesA > 0 || b[1].salesB > 0)
        .sort((a,b) => b[1].salesB - a[1].salesB);
        
    if (beatsList.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: var(--text-muted);">No sales recorded in the selected weeks.</td></tr>`;
        return;
    }
    
    const chartLabels = [];
    const chartDataA = [];
    const chartDataB = [];
    
    beatsList.forEach(entry => {
        const name = entry[0];
        const stats = entry[1];
        
        const activeSrs = new Set([...stats.srsA, ...stats.srsB]).size;
        const diff = stats.salesB - stats.salesA;
        const pct = stats.salesA > 0 ? (diff / stats.salesA) * 100 : (stats.salesB > 0 ? 100 : 0);
        
        let trendHtml = '';
        if (diff === 0) trendHtml = '<span class="text-secondary"><i data-lucide="minus"></i> Flat</span>';
        else if (diff > 0) trendHtml = '<span class="text-emerald"><i data-lucide="trending-up"></i> Up</span>';
        else trendHtml = '<span class="text-rose"><i data-lucide="trending-down"></i> Down</span>';
        
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><strong>${name}</strong></td>
            <td>${activeSrs} SRs</td>
            <td style="text-align: right;">₹${stats.salesA.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</td>
            <td style="text-align: right;">₹${stats.salesB.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</td>
            <td style="text-align: right;" class="${diff >= 0 ? 'text-emerald' : 'text-rose'}">
                ${diff >= 0 ? '+' : ''}₹${diff.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
            </td>
            <td style="text-align: right;" class="${pct >= 0 ? 'text-emerald' : 'text-rose'}">
                ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%
            </td>
            <td>${trendHtml}</td>
        `;
        tbody.appendChild(tr);
        
        // Chart datasets
        chartLabels.push(name);
        chartDataA.push(stats.salesA);
        chartDataB.push(stats.salesB);
    });
    
    lucide.createIcons();
    
    // Render WoW Beat Comparison Chart
    const ctx = document.getElementById('chart-beat-comparison').getContext('2d');
    if (state.charts.beatComparison) state.charts.beatComparison.destroy();
    
    state.charts.beatComparison = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: chartLabels,
            datasets: [
                {
                    label: `Week A (${formatMinDate(weekAObj.start)})`,
                    data: chartDataA,
                    backgroundColor: 'rgba(99, 102, 241, 0.45)',
                    borderColor: 'rgba(99, 102, 241, 1)',
                    borderWidth: 1
                },
                {
                    label: `Week B (${formatMinDate(weekBObj.start)})`,
                    data: chartDataB,
                    backgroundColor: 'rgba(139, 92, 246, 0.45)',
                    borderColor: 'rgba(139, 92, 246, 1)',
                    borderWidth: 1
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { labels: { color: '#94a3b8' } }
            },
            scales: {
                x: { ticks: { color: '#64748b' }, grid: { display: false } },
                y: { ticks: { color: '#64748b' }, grid: { color: 'rgba(255,255,255,0.03)' } }
            }
        }
    });
}

// ==========================================
// RENDER TAB: MONTH-ON-MONTH TRENDS
// ==========================================

function renderMoMTrends() {
    const monthlyMap = new Map(); // "YYYY-MM" -> { bottles: 0, pouches: 0, loose: 0, value: 0 }
    
    state.reports.forEach(r => {
        const date = new Date(r.date);
        const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
        
        if (!monthlyMap.has(key)) {
            monthlyMap.set(key, { bottles: 0, pouches: 0, loose: 0, value: 0 });
        }
        
        const data = monthlyMap.get(key);
        data.bottles += r.bottles;
        data.pouches += r.pouches;
        data.loose += r.loose;
        data.value += r.value;
    });
    
    const months = Array.from(monthlyMap.keys()).sort();
    
    const getMonthLabel = (key) => {
        const parts = key.split('-');
        const names = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
        return `${names[parseInt(parts[1]) - 1]} ${parts[0]}`;
    };
    
    const labels = months.map(getMonthLabel);
    
    // MoM Summary Table
    const tbody = document.querySelector('#mom-summary-table tbody');
    tbody.innerHTML = '';
    
    if (months.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: var(--text-muted);">No reports uploaded yet.</td></tr>`;
        return;
    }
    
    let chartRev = [];
    let chartBottles = [];
    let chartPouches = [];
    let chartLoose = [];
    
    months.forEach((mKey, idx) => {
        const data = monthlyMap.get(mKey);
        
        // Growth calc
        let growthPct = 0;
        if (idx > 0) {
            const prev = monthlyMap.get(months[idx - 1]).value;
            growthPct = prev > 0 ? ((data.value - prev) / prev) * 100 : 0;
        }
        
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><strong>${getMonthLabel(mKey)}</strong></td>
            <td style="text-align: right;">${data.bottles.toLocaleString('en-IN')}</td>
            <td style="text-align: right;">${data.pouches.toLocaleString('en-IN')}</td>
            <td style="text-align: right;">${data.loose.toLocaleString('en-IN')}</td>
            <td style="text-align: right;" class="text-emerald">₹${data.value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</td>
            <td style="text-align: right;" class="${growthPct >= 0 ? 'text-emerald' : 'text-rose'}">
                ${idx === 0 ? '-' : `${growthPct >= 0 ? '+' : ''}${growthPct.toFixed(1)}%`}
            </td>
        `;
        tbody.appendChild(tr);
        
        // Populate chart lists
        chartRev.push(data.value);
        chartBottles.push(data.bottles);
        chartPouches.push(data.pouches);
        chartLoose.push(data.loose);
    });
    
    // Render Revenue Trend Chart
    const ctxRev = document.getElementById('chart-mom-revenue').getContext('2d');
    if (state.charts.momRevenue) state.charts.momRevenue.destroy();
    
    state.charts.momRevenue = new Chart(ctxRev, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [{
                label: 'Monthly Revenue (₹)',
                data: chartRev,
                borderColor: '#6366f1',
                backgroundColor: 'rgba(99, 102, 241, 0.05)',
                borderWidth: 3,
                tension: 0.2,
                fill: true
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                x: { ticks: { color: '#64748b' }, grid: { display: false } },
                y: { ticks: { color: '#64748b' }, grid: { color: 'rgba(255,255,255,0.03)' } }
            }
        }
    });
    
    // Render Category mix Stacked bar chart
    const ctxCat = document.getElementById('chart-mom-category').getContext('2d');
    if (state.charts.momCategory) state.charts.momCategory.destroy();
    
    state.charts.momCategory = new Chart(ctxCat, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [
                {
                    label: 'Bottles',
                    data: chartBottles,
                    backgroundColor: '#06b6d4'
                },
                {
                    label: 'Pouches',
                    data: chartPouches,
                    backgroundColor: '#10b981'
                },
                {
                    label: 'Loose',
                    data: chartLoose,
                    backgroundColor: '#8b5cf6'
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { labels: { color: '#94a3b8' } }
            },
            scales: {
                x: { stacked: true, ticks: { color: '#64748b' }, grid: { display: false } },
                y: { stacked: true, ticks: { color: '#64748b' }, grid: { color: 'rgba(255,255,255,0.03)' } }
            }
        }
    });
}

// ==========================================
// RENDER TAB: SETTINGS & TOOLS
// ==========================================

function savePricesSetting() {
    const bottlePrice = parseFloat(document.getElementById('price-bottles').value) || 0;
    const pouchPrice = parseFloat(document.getElementById('price-pouches').value) || 0;
    const loosePrice = parseFloat(document.getElementById('price-loose').value) || 0;
    
    state.settings.prices.bottles = bottlePrice;
    state.settings.prices.pouches = pouchPrice;
    state.settings.prices.loose = loosePrice;
    
    saveSettingsToDb()
        .then(() => {
            // Re-calculate values of all existing database reports
            state.reports.forEach(r => {
                r.value = (r.bottles * bottlePrice) + 
                          (r.pouches * pouchPrice) + 
                          (r.loose * loosePrice);
            });
            return saveReportsToDb(state.reports);
        })
        .then(() => {
            alert('Settings saved and all report values re-calculated!');
            updateDashboard();
        })
        .catch(err => {
            alert('Failed to save prices: ' + err);
        });
}

function exportDatabaseToJson() {
    if (state.reports.length === 0) {
        alert('There is no data to export!');
        return;
    }
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(state.reports, null, 2));
    const dlAnchorElem = document.createElement('a');
    dlAnchorElem.setAttribute("href", dataStr);
    dlAnchorElem.setAttribute("download", `sr_sales_export_${new Date().toISOString().substring(0,10)}.json`);
    dlAnchorElem.click();
}

function resetApplicationDatabase() {
    if (!confirm('Are you absolutely sure you want to delete all local sales reports and configuration? This cannot be undone.')) {
        return;
    }
    
    clearDatabase()
        .then(() => {
            alert('Database erased successfully.');
            location.reload();
        })
        .catch(err => {
            alert('Reset failed: ' + err);
        });
}

function generateMockData() {
    if (state.reports.length > 0) {
        if (!confirm('Generating mock data will add records to your existing database. Continue?')) return;
    }
    
    const mockReps = ['Jignesh Vadodariya (Rajkot)', 'Bipin (AHM)', 'Kamini (Surat)', 'Krish (Baroda)', 'Krunal (Vapi)', 'Prakash (Vapi)'];
    const mockBeats = ['VIP Road', 'Bajring Vadi', 'Vesu Road', 'Katargam', 'Adajan', 'Varachha'];
    const mockDists = ['Egal Marketing', 'Jay Bhavani', 'Krishna Enterprises', 'TF Distributors'];
    
    const records = [];
    
    // Generate records for last 60 days
    const now = new Date();
    for (let i = 60; i >= 0; i--) {
        const currentDate = new Date();
        currentDate.setDate(now.getDate() - i);
        const dateStr = currentDate.toISOString().substring(0, 10);
        
        // Skip Sundays (standard sales day-off)
        if (currentDate.getDay() === 0) continue;
        
        // Every day, 2-3 reps post reports
        const repsTodayCount = Math.floor(Math.random() * 2) + 2; 
        const selectedReps = [...mockReps].sort(() => 0.5 - Math.random()).slice(0, repsTodayCount);
        
        selectedReps.forEach((rep, repIdx) => {
            const beat = mockBeats[(mockReps.indexOf(rep) + repIdx) % mockBeats.length];
            const dist = mockDists[mockReps.indexOf(rep) % mockDists.length];
            
            // Random volumes
            const bottles = Math.floor(Math.random() * 30) + 5; // 5 to 35 bottles
            // 60% chance of pouch sales
            const pouches = Math.random() > 0.4 ? (Math.floor(Math.random() * 10) + 1) * 150 : 0; // pati-sized units e.g. 150 to 1500
            // 20% chance of loose sales
            const loose = Math.random() > 0.8 ? Math.floor(Math.random() * 5) + 1 : 0;
            
            const value = (bottles * state.settings.prices.bottles) + 
                          (pouches * state.settings.prices.pouches) + 
                          (loose * state.settings.prices.loose);
            
            // 92% chance reported matches calculated, 8% chance of slight math discrepancy
            let reportedValue = value;
            if (Math.random() > 0.92) {
                const discrepancies = [-45, 90, -150, 350, -5];
                reportedValue = Math.max(0, value + discrepancies[Math.floor(Math.random() * discrepancies.length)]);
            }
            
            records.push({
                date: dateStr,
                sender: rep,
                beat: beat,
                distributor: dist,
                bottles,
                pouches,
                loose,
                value,
                reportedValue,
                isValid: true
            });
        });
    }
    
    saveReportsToDb(records)
        .then(() => {
            alert(`Generated and saved ${records.length} mock daily records across 2 months!`);
            location.reload();
        })
        .catch(err => {
            alert('Failed to generate mock data: ' + err);
        });
}

function handlePhoneMappingSubmit(e) {
    e.preventDefault();
    const phoneInput = document.getElementById('map-phone-number');
    const srInput = document.getElementById('map-sr-name');
    
    const phone = phoneInput.value.trim();
    const rawSrName = stripInvisibleChars(srInput.value).replace(/\s+/g, ' ').trim();
    
    if (!phone || !rawSrName) return;
    
    const normalized = normalizePhone(phone);
    if (!normalized) {
        alert('Invalid phone number. It must contain numeric digits.');
        return;
    }
    
    const resolvedSrName = resolveRegisteredRepName(rawSrName);
    state.phoneMappings[normalized] = resolvedSrName;
    const addedRep = ensureRepRegisteredInList(resolvedSrName, 'Active');
    
    savePhoneMappingsToDb()
        .then(() => addedRep ? saveSalesRepsListToDb().then(() => syncSingleRepToSupabase(resolvedSrName, 'Active')) : Promise.resolve())
        .then(() => rematchSavedReportsWithMappings(true))
        .then((updatedCount) => {
            updateDashboard();
            renderRepsLeaderboard();
            phoneInput.value = '';
            srInput.value = '';
            let msg = addedRep
                ? `Phone mapping saved and "${resolvedSrName}" was automatically added to Sales Representatives Registry!`
                : `Phone mapping saved (${normalized} -> ${resolvedSrName})!`;
            if (updatedCount > 0) {
                msg += `\n\nAutomatically updated ${updatedCount} existing saved report(s) in your database.`;
            }
            alert(msg);
        })
        .catch(err => {
            alert('Failed to save mapping: ' + err);
        });
}

function rematchSavedReportsWithMappings(silent = false) {
    const toUpdate = [];
    state.reports.forEach(r => {
        const resolved = resolveRegisteredRepName(r.sender);
        if (resolved && resolved !== r.sender) {
            toUpdate.push(Object.assign({}, r, { sender: resolved }));
        }
    });

    if (toUpdate.length === 0) {
        if (!silent) alert('All saved reports in your database already match your current Phone Mappings and Sales Rep Registry!');
        return Promise.resolve(0);
    }

    return saveReportsToDb(toUpdate).then(() => {
        updateDashboard();
        renderRepsLeaderboard();
        if (!silent) {
            alert(`Successfully re-matched and updated ${toUpdate.length} saved report(s) using your latest phone mappings and rep names!`);
        }
        return toUpdate.length;
    });
}

function renderPhoneMappingsTable() {
    const tbody = document.querySelector('#phone-mappings-table tbody');
    if (!tbody) return;
    tbody.innerHTML = '';
    
    const keys = Object.keys(state.phoneMappings).sort();
    
    if (keys.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="3" style="text-align: center; color: var(--text-muted);">No phone mappings configured. Add one above!</td>
            </tr>
        `;
        return;
    }
    
    keys.forEach(k => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><code>${k}</code></td>
            <td><strong>${state.phoneMappings[k]}</strong></td>
            <td style="text-align: right;">
                <button class="btn btn-danger btn-sm" onclick="deletePhoneMapping('${k}')" style="padding: 0.15rem 0.4rem;">
                    <i data-lucide="trash-2" style="width: 14px; height: 14px;"></i> Delete
                </button>
            </td>
        `;
        tbody.appendChild(tr);
    });
    
    lucide.createIcons();
}

window.deletePhoneMapping = function(phoneKey) {
    if (!confirm(`Are you sure you want to delete the mapping for ${phoneKey}?`)) return;
    
    delete state.phoneMappings[phoneKey];
    
    savePhoneMappingsToDb()
        .then(() => {
            alert('Mapping deleted successfully.');
        })
        .catch(err => {
            alert('Failed to delete mapping: ' + err);
        });
};

function renderDistributorsLeaderboard() {
    const query = document.getElementById('dist-search-input').value.toLowerCase();
    const tbody = document.querySelector('#dist-leaderboard-table tbody');
    if (!tbody) return;
    tbody.innerHTML = '';
    
    // Group records by distributor
    const distMap = new Map();
    state.reports.forEach(r => {
        const distName = normalizeDistributorName(r.distributor || 'Direct Retailer');
        if (!distMap.has(distName)) {
            distMap.set(distName, { bottles: 0, pouches: 0, loose: 0, value: 0, count: 0 });
        }
        const data = distMap.get(distName);
        data.bottles += r.bottles;
        data.pouches += r.pouches;
        data.loose += r.loose;
        data.value += r.value;
        data.count++;
    });
    
    let sortedDists = Array.from(distMap.entries()).sort((a,b) => b[1].value - a[1].value);
    
    if (query) {
        sortedDists = sortedDists.filter(entry => entry[0].toLowerCase().includes(query));
    }
    
    if (sortedDists.length === 0) {
        tbody.innerHTML = `<tr><td colspan="2" style="text-align: center; color: var(--text-muted);">No distributors found.</td></tr>`;
        return;
    }
    
    sortedDists.forEach(entry => {
        const name = entry[0];
        const val = entry[1].value;
        const tr = document.createElement('tr');
        tr.style.cursor = 'pointer';
        if (state.selectedDistributor === name) tr.style.backgroundColor = 'rgba(99,102,241,0.06)';
        
        tr.innerHTML = `
            <td><strong style="color: ${state.selectedDistributor === name ? 'var(--accent-indigo)' : 'var(--text-primary)'}">${name}</strong></td>
            <td style="text-align: right;" class="text-emerald">₹${val.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</td>
        `;
        
        tr.addEventListener('click', () => {
            selectDistributor(name);
            // Highlight row
            document.querySelectorAll('#dist-leaderboard-table tbody tr').forEach(r => r.style.backgroundColor = '');
            tr.style.backgroundColor = 'rgba(99,102,241,0.06)';
        });
        
        tbody.appendChild(tr);
    });
    
    // If a distributor was selected or we auto-select the first one
    if (state.selectedDistributor && distMap.has(state.selectedDistributor)) {
        renderDistributorDetail(state.selectedDistributor, distMap.get(state.selectedDistributor));
    } else if (sortedDists.length > 0) {
        selectDistributor(sortedDists[0][0]);
    }
}

function selectDistributor(name) {
    state.selectedDistributor = name;
    renderDistributorsLeaderboard();
}

function renderDistributorDetail(name, summary) {
    document.getElementById('dist-detail-placeholder').classList.add('hidden');
    const content = document.getElementById('dist-detail-content');
    content.classList.remove('hidden');
    
    document.getElementById('detail-dist-name').textContent = name;
    document.getElementById('detail-dist-status').classList.remove('hidden');
    
    document.getElementById('detail-dist-revenue').textContent = `₹${summary.value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
    document.getElementById('detail-dist-bottles').textContent = summary.bottles.toLocaleString('en-IN');
    document.getElementById('detail-dist-pouches').textContent = summary.pouches.toLocaleString('en-IN');
    document.getElementById('detail-dist-loose').textContent = summary.loose.toLocaleString('en-IN');
    
    // History table
    const distReports = state.reports.filter(r => normalizeDistributorName(r.distributor || 'Direct Retailer') === name).reverse();
    const tbody = document.querySelector('#dist-history-table tbody');
    tbody.innerHTML = '';
    
    distReports.forEach(r => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td>${r.date}</td>
            <td><strong>${r.sender}</strong></td>
            <td>${r.beat}</td>
            <td>${r.bottles}</td>
            <td>${r.pouches}</td>
            <td>${r.loose}</td>
            <td class="text-emerald">₹${r.value.toFixed(2)}</td>
        `;
        tbody.appendChild(tr);
    });
    
    // Distributor Purchases Trend Chart
    const ctx = document.getElementById('chart-dist-trend').getContext('2d');
    if (state.charts.distTrend) state.charts.distTrend.destroy();
    
    // Group reports chronologically
    const sortedReports = [...distReports].reverse();
    const dates = sortedReports.map(r => r.date);
    const revs = sortedReports.map(r => r.value);
    
    const formattedDates = dates.map(d => {
        const parts = d.split('-');
        return parts.length === 3 ? `${parts[2]}/${parts[1]}` : d;
    });
    
    state.charts.distTrend = new Chart(ctx, {
        type: 'line',
        data: {
            labels: formattedDates,
            datasets: [{
                label: 'Purchases (₹)',
                data: revs,
                borderColor: '#10b981',
                backgroundColor: 'rgba(16, 185, 129, 0.1)',
                borderWidth: 2,
                tension: 0.3,
                fill: true
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false }
            },
            scales: {
                x: {
                    grid: { color: 'rgba(255,255,255,0.02)' },
                    ticks: { color: '#64748b', font: { family: 'Inter', size: 10 } }
                },
                y: {
                    grid: { color: 'rgba(255,255,255,0.02)' },
                    ticks: { color: '#64748b', font: { family: 'Inter', size: 10 } }
                }
            }
        }
    });
}

window.runDatabaseDiagnostics = function() {
    const tbody = document.querySelector('#db-diagnostics-table tbody');
    if (!tbody) return;
    tbody.innerHTML = '';
    
    if (!state.reports || state.reports.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align: center; color: var(--text-muted);">No records found in database.</td></tr>';
        return;
    }
    
    const senderMap = new Map();
    state.reports.forEach(r => {
        const sender = r.sender || 'Unknown';
        if (!senderMap.has(sender)) {
            senderMap.set(sender, { count: 0, bottles: 0, pouches: 0, value: 0 });
        }
        const data = senderMap.get(sender);
        data.count++;
        data.bottles += r.bottles || 0;
        data.pouches += r.pouches || 0;
        data.value += r.value || 0;
    });
    
    const sortedSenders = Array.from(senderMap.entries()).sort((a, b) => b[1].value - a[1].value);
    
    sortedSenders.forEach(entry => {
        const sender = entry[0];
        const resolved = resolveRegisteredRepName(sender);
        const data = entry[1];
        
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><strong>${sender}</strong></td>
            <td class="text-indigo"><strong>${resolved}</strong></td>
            <td style="text-align: right;">${data.count}</td>
            <td style="text-align: right;">${data.bottles.toLocaleString()}</td>
            <td style="text-align: right;">${data.pouches.toLocaleString()}</td>
            <td style="text-align: right;" class="text-emerald">₹${data.value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</td>
        `;
        tbody.appendChild(tr);
    });
};

window.generateSmartInsights = function() {
    const repsContainer = document.getElementById('insights-reps-container');
    const beatsContainer = document.getElementById('insights-beats-container');
    const productsContainer = document.getElementById('insights-products-container');
    const auditContainer = document.getElementById('insights-audit-container');
    
    if (!repsContainer || !beatsContainer || !productsContainer || !auditContainer) return;
    
    // Clear containers
    repsContainer.innerHTML = '';
    beatsContainer.innerHTML = '';
    productsContainer.innerHTML = '';
    auditContainer.innerHTML = '';
    
    const reports = state.reports;
    if (!reports || reports.length === 0) {
        const noDataHtml = `<div style="grid-column: span 3; text-align: center; padding: 2rem; color: var(--text-muted);">
            <i data-lucide="info" style="width: 32px; height: 32px; margin-bottom: 0.5rem;"></i>
            <p>No sales data available. Please upload records to generate insights.</p>
        </div>`;
        repsContainer.innerHTML = noDataHtml;
        beatsContainer.innerHTML = `<div style="text-align: center; color: var(--text-muted); padding: 1rem;">No data available.</div>`;
        productsContainer.innerHTML = `<div style="text-align: center; color: var(--text-muted); padding: 1rem;">No data available.</div>`;
        auditContainer.innerHTML = `<div style="text-align: center; color: var(--text-muted); padding: 1rem; grid-column: span 2;">No data available.</div>`;
        lucide.createIcons();
        return;
    }
    
    // 1. SALES REPRESENTATIVES ANALYSIS
    const repsData = {};
    reports.forEach(r => {
        const name = resolveRegisteredRepName(r.sender);
        if (!repsData[name]) {
            repsData[name] = { name, bottles: 0, pouches: 0, loose: 0, value: 0, count: 0, discrepancy: 0 };
        }
        repsData[name].bottles += r.bottles;
        repsData[name].pouches += r.pouches;
        repsData[name].loose += r.loose;
        repsData[name].value += r.value;
        repsData[name].count++;
        repsData[name].discrepancy += Math.abs((r.reportedValue || 0) - r.value);
    });
    
    const repsList = Object.values(repsData).sort((a, b) => b.value - a.value);
    
    repsList.forEach(rep => {
        let suggestion = "";
        let statusClass = "trend-neutral";
        let statusIcon = "sparkles";
        
        if (rep.value > 150000) {
            suggestion = `<strong>Top Performer</strong>: Dominates the sales pipeline. Recommend sharing their route techniques (e.g. Adajan/City Light) with other representatives. Focus on upselling Bottles.`;
            statusClass = "trend-up";
            statusIcon = "award";
        } else if (rep.pouches > 10000 && rep.bottles < 100) {
            suggestion = `<strong>Pouch Specialist</strong>: High volume in sachets, but Bottles represent less than 2% of sales. Suggest presenting Bottle bundles/deals to current retailers.`;
            statusClass = "trend-neutral";
            statusIcon = "trending-up";
        } else if (rep.value < 50000) {
            suggestion = `<strong>Growth Opportunity</strong>: Low overall value. Check coverage frequency. Recommending scheduling visits during high-volume weekdays (Wed/Fri) to capture more retail outlets.`;
            statusClass = "trend-down";
            statusIcon = "trending-down";
        } else {
            suggestion = `<strong>Steady Sales</strong>: Balanced portfolio. Recommend focusing on expanding distributor partnerships in Rajkot or Baroda to transition to the next sales tier.`;
            statusClass = "trend-neutral";
            statusIcon = "lightbulb";
        }
        
        if (rep.discrepancy > 1000) {
            suggestion += ` <span style="display: block; margin-top: 0.5rem; color: #f43f5e; font-size: 0.75rem; font-weight: 500;"><i data-lucide="alert-triangle" style="width:12px;height:12px;vertical-align:middle;margin-right:2px;"></i> Audit Needed: High variance of ₹${Math.round(rep.discrepancy).toLocaleString('en-IN')} detected in reported bills.</span>`;
        }
        
        const card = document.createElement('div');
        card.className = 'dashboard-card';
        card.style.border = '1px solid rgba(255,255,255,0.03)';
        card.style.backgroundColor = 'rgba(255,255,255,0.01)';
        card.style.padding = '1rem';
        card.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 0.5rem;">
                <h4 style="font-size: 0.95rem; font-weight: 600; color: var(--text-primary);">${rep.name}</h4>
                <span class="stat-indicator ${statusClass}" style="padding: 2px 6px; font-size: 0.75rem;"><i data-lucide="${statusIcon}"></i> ${rep.count} Days</span>
            </div>
            <div style="font-size: 0.8rem; color: var(--text-muted); margin-bottom: 0.75rem;">
                Total Sales: <strong style="color: var(--accent-emerald);">₹${Math.round(rep.value).toLocaleString('en-IN')}</strong> | 
                B: ${rep.bottles.toLocaleString()} | 
                P: ${rep.pouches.toLocaleString()}
            </div>
            <p style="font-size: 0.825rem; line-height: 1.4; color: var(--text-secondary);">${suggestion}</p>
        `;
        repsContainer.appendChild(card);
    });
    
    // 2. BEATS & ROUTE OPTIMIZATION
    const beatsData = {};
    reports.forEach(r => {
        const beat = r.beat || 'General Route';
        if (!beatsData[beat]) {
            beatsData[beat] = { name: beat, value: 0, bottles: 0, pouches: 0, reps: new Set() };
        }
        beatsData[beat].value += r.value;
        beatsData[beat].bottles += r.bottles;
        beatsData[beat].pouches += r.pouches;
        beatsData[beat].reps.add(resolveRegisteredRepName(r.sender));
    });
    
    const beatsList = Object.values(beatsData).sort((a, b) => b.value - a.value);
    
    if (beatsList.length > 0) {
        const topBeat = beatsList[0];
        const repsString = Array.from(topBeat.reps).join(', ');
        const totalCompanyVal = reports.reduce((acc, r)=>acc+r.value, 0);
        const ratio = totalCompanyVal > 0 ? Math.round((topBeat.value / totalCompanyVal) * 100) : 0;
        const topBeatHtml = `
            <div class="stat-card" style="border-left: 4px solid var(--accent-indigo); background: rgba(99,102,241,0.03); margin-bottom: 0.5rem; padding: 0.75rem;">
                <div style="display: flex; justify-content: space-between; margin-bottom: 0.25rem;">
                    <span style="font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--accent-indigo); font-weight: 600;">Top Performing Route</span>
                    <span style="font-weight: 700; color: var(--text-primary);">₹${Math.round(topBeat.value).toLocaleString('en-IN')}</span>
                </div>
                <strong style="color: var(--text-primary); font-size: 0.95rem;">${topBeat.name}</strong>
                <p style="font-size: 0.8rem; color: var(--text-muted); margin-top: 0.25rem;">
                    Active Sales Reps: <strong>${repsString}</strong>. High volume channel representing ${ratio}% of total company sales. Expand retailer count here.
                </p>
            </div>
        `;
        beatsContainer.innerHTML += topBeatHtml;
    }
    
    if (beatsList.length > 1) {
        const lowBeat = beatsList[beatsList.length - 1];
        const lowBeatHtml = `
            <div class="stat-card" style="border-left: 4px solid var(--accent-orange); background: rgba(245,158,11,0.03); margin-bottom: 0.5rem; padding: 0.75rem;">
                <div style="display: flex; justify-content: space-between; margin-bottom: 0.25rem;">
                    <span style="font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--accent-orange); font-weight: 600;">Underperforming Route</span>
                    <span style="font-weight: 700; color: var(--text-primary);">₹${Math.round(lowBeat.value).toLocaleString('en-IN')}</span>
                </div>
                <strong style="color: var(--text-primary); font-size: 0.95rem;">${lowBeat.name}</strong>
                <p style="font-size: 0.8rem; color: var(--text-muted); margin-top: 0.25rem;">
                    Lowest sales generated. Suggest audit: Is this beat covered regularly? Schedule direct retail incentives or assign an experienced rep to re-engage shopkeepers.
                </p>
            </div>
        `;
        beatsContainer.innerHTML += lowBeatHtml;
    }
    
    const bottleHeavyBeat = beatsList.find(b => b.bottles > b.pouches * 0.1);
    if (bottleHeavyBeat) {
        beatsContainer.innerHTML += `
            <div class="stat-card" style="border-left: 4px solid var(--accent-cyan); background: rgba(6,182,212,0.03); padding: 0.75rem;">
                <div style="display: flex; justify-content: space-between; margin-bottom: 0.25rem;">
                    <span style="font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--accent-cyan); font-weight: 600;">Product Mix Recommendation</span>
                    <i data-lucide="lightbulb" class="text-cyan" style="width: 16px; height: 16px;"></i>
                </div>
                <strong style="color: var(--text-primary); font-size: 0.95rem;">${bottleHeavyBeat.name}</strong>
                <p style="font-size: 0.8rem; color: var(--text-muted); margin-top: 0.25rem;">
                    This beat shows high acceptance for premium **Bottles** (${bottleHeavyBeat.bottles} sold). Recommend pitching the 1-Litre bottles to local restaurant/hotel outlets here to maximize order size.
                </p>
            </div>
        `;
    }
    
    // 3. PRODUCT TYPE PERFORMANCE
    let totalB = 0, totalP = 0, totalL = 0, totalVal = 0;
    reports.forEach(r => {
        totalB += r.bottles;
        totalP += r.pouches;
        totalL += r.loose;
        totalVal += r.value;
    });
    
    const revB = totalB * state.settings.prices.bottles;
    const revP = totalP * state.settings.prices.pouches;
    const revL = totalL * state.settings.prices.loose;
    
    const shareB = totalVal > 0 ? (revB / totalVal) * 100 : 0;
    const shareP = totalVal > 0 ? (revP / totalVal) * 100 : 0;
    const shareL = totalVal > 0 ? (revL / totalVal) * 100 : 0;
    
    const prodList = [
        { name: 'Bottles (Bottle Price)', qty: totalB, rev: revB, share: shareB, color: 'var(--accent-cyan)' },
        { name: 'Pouches (Pouch Price)', qty: totalP, rev: revP, share: shareP, color: 'var(--accent-emerald)' },
        { name: 'Loose Sales (Loose Price)', qty: totalL, rev: revL, share: shareL, color: 'var(--accent-violet)' }
    ].sort((a,b) => b.rev - a.rev);
    
    prodList.forEach((prod, idx) => {
        let recText = "";
        if (prod.share > 60) {
            recText = `Critical product pillar representing ${prod.share.toFixed(1)}% of total company turnover. Secure distributor stocks in Egal Marketing and Pooja Trading to prevent stockouts.`;
        } else if (prod.share < 5) {
            recText = `Low revenue share (${prod.share.toFixed(1)}%). Consider introducing lower pricing thresholds for bulk distributors or doing product sampling runs in Surat.`;
        } else {
            recText = `Steady contributor (${prod.share.toFixed(1)}% share). Push for higher penetration in Rajkot and Baroda where demand matches average tiers.`;
        }
        
        const prodCard = `
            <div style="background: rgba(255,255,255,0.01); border: 1px solid rgba(255,255,255,0.03); border-radius: 6px; padding: 0.75rem;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.25rem;">
                    <div style="display: flex; align-items: center; gap: 0.5rem;">
                        <span style="display: inline-block; width: 8px; height: 8px; border-radius: 50%; background-color: ${prod.color};"></span>
                        <strong style="color: var(--text-primary); font-size: 0.875rem;">${prod.name}</strong>
                    </div>
                    <span style="font-size: 0.8rem; font-weight: 600; color: ${prod.color};">${prod.share.toFixed(1)}% Share</span>
                </div>
                <div style="font-size: 0.775rem; color: var(--text-muted); margin-bottom: 0.5rem;">
                    Qty Sold: <strong>${prod.qty.toLocaleString()} units</strong> | Revenue: <strong>₹${Math.round(prod.rev).toLocaleString('en-IN')}</strong>
                </div>
                <p style="font-size: 0.8rem; line-height: 1.4; color: var(--text-secondary); margin: 0;">${recText}</p>
            </div>
        `;
        productsContainer.innerHTML += prodCard;
    });
    
    // 4. DISCREPANCY & AUDIT WARNING CENTER
    const audits = [];
    reports.forEach((r, idx) => {
        const repVal = r.reportedValue || 0;
        const diff = repVal - r.value;
        const absDiff = Math.abs(diff);
        
        if (absDiff > 10.00) {
            audits.push({
                idx,
                date: r.date,
                sender: resolveRegisteredRepName(r.sender),
                beat: r.beat,
                distributor: r.distributor,
                calc: r.value,
                rep: repVal,
                diff: diff
            });
        }
    });
    
    const repAudits = {};
    audits.forEach(a => {
        if (!repAudits[a.sender]) {
            repAudits[a.sender] = { name: a.sender, count: 0, totalDiff: 0, routes: new Set() };
        }
        repAudits[a.sender].count++;
        repAudits[a.sender].totalDiff += a.diff;
        repAudits[a.sender].routes.add(a.beat);
    });
    
    const repAuditList = Object.values(repAudits).sort((a,b) => Math.abs(b.totalDiff) - Math.abs(a.totalDiff));
    
    if (repAuditList.length === 0) {
        auditContainer.innerHTML = `
            <div style="grid-column: span 2; text-align: center; padding: 1.5rem; color: var(--accent-emerald); background: rgba(16,185,129,0.02); border: 1px solid rgba(16,185,129,0.1); border-radius: 8px;">
                <i data-lucide="check-circle" style="width: 24px; height: 24px; vertical-align: middle; margin-right: 0.5rem;"></i>
                <span style="font-weight: 500;">Perfect Audit Health! All representative reported values match calculated system values.</span>
            </div>
        `;
    } else {
        repAuditList.forEach(audit => {
            const statusColor = audit.totalDiff > 0 ? 'var(--accent-cyan)' : 'var(--accent-orange)';
            const diffLabel = audit.totalDiff > 0 ? `Over-reported by +₹${Math.round(audit.totalDiff).toLocaleString('en-IN')}` : `Under-reported by -₹${Math.round(Math.abs(audit.totalDiff)).toLocaleString('en-IN')}`;
            const routesString = Array.from(audit.routes).join(', ');
            
            const auditCard = `
                <div class="stat-card" style="border: 1px solid rgba(239,68,68,0.15); background: rgba(239,68,68,0.02); padding: 0.75rem; border-radius: 8px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem;">
                        <strong style="color: var(--text-primary); font-size: 0.9rem;">${audit.name}</strong>
                        <span style="font-size: 0.75rem; font-weight: 600; color: #f43f5e; background: rgba(244,63,94,0.1); padding: 2px 8px; border-radius: 12px;">${audit.count} Discrepancies</span>
                    </div>
                    <div style="font-size: 0.85rem; font-weight: 600; color: ${statusColor}; margin-bottom: 0.25rem;">
                        ${diffLabel}
                    </div>
                    <p style="font-size: 0.775rem; color: var(--text-secondary); margin: 0; line-height: 1.4;">
                        Discrepancies found on route(s): <strong>${routesString}</strong>. Check if the representative is using correct product pricing (Bottle: ₹70, Pouch: ₹7/₹8.34, Loose: ₹400) or if orders were calculated with manual discounts.
                    </p>
                </div>
            `;
            auditContainer.innerHTML += auditCard;
        });
    }
    
    lucide.createIcons();
};

function updateCloudSyncUI() {
    const url = state.settings.cloud ? state.settings.cloud.supabaseUrl : '';
    const key = state.settings.cloud ? state.settings.cloud.supabaseKey : '';
    const portal = state.settings.cloud ? state.settings.cloud.portalUrl : 'mobile-entry.html';
    
    const badge = document.getElementById('cloud-connection-status');
    const btnSync = document.getElementById('btn-sync-cloud');
    const syncDesc = document.getElementById('cloud-sync-desc');
    const qrContainer = document.getElementById('cloud-qrcode-container');
    const linkContainer = document.getElementById('cloud-qrcode-link-container');
    
    if (!badge || !btnSync) return;
    
    if (url && key) {
        badge.textContent = 'Connected';
        badge.style.background = 'rgba(16, 185, 129, 0.1)';
        badge.style.color = 'var(--accent-emerald)';
        badge.style.borderColor = 'rgba(16, 185, 129, 0.2)';
        
        btnSync.removeAttribute('disabled');
        if (syncDesc) syncDesc.textContent = 'Cloud database configured. Ready to sync submissions.';
        
        if (qrContainer) {
            qrContainer.innerHTML = '';
            
            const absolutePortalUrl = portal.startsWith('http') 
                ? portal 
                : new URL(portal, window.location.href).href;
                
            const qrText = `${absolutePortalUrl}?url=${encodeURIComponent(url)}&key=${encodeURIComponent(key)}&b=${state.settings.prices.bottles}&p=${state.settings.prices.pouches}&l=${state.settings.prices.loose}`;
            
            qrContainer.setAttribute('title', 'Click to open mobile portal in new tab for testing');
            
            // Remove previous event listener by cloning node
            const newQrContainer = qrContainer.cloneNode(true);
            qrContainer.parentNode.replaceChild(newQrContainer, qrContainer);
            
            newQrContainer.addEventListener('click', () => {
                window.open(qrText, '_blank');
            });
            
            try {
                new QRCode(newQrContainer, {
                    text: qrText,
                    width: 120,
                    height: 120,
                    colorDark : "#000000",
                    colorLight : "#ffffff",
                    correctLevel : QRCode.CorrectLevel.L
                });
            } catch (err) {
                console.error('Failed to generate QR Code:', err);
                newQrContainer.innerHTML = '<div style="color:red;font-size:0.7rem;">QR Code Error</div>';
            }
            
            if (linkContainer) {
                linkContainer.innerHTML = `<a href="${qrText}" target="_blank" style="color: var(--accent-indigo); font-size: 0.725rem; font-weight: 600; text-decoration: underline; margin-top: 0.5rem; display: block;">Open Mobile Portal (Click to Test)</a>`;
            }
            
            // Setup Copy Config Link button
            const btnCopy = document.getElementById('btn-copy-config-link');
            if (btnCopy) {
                btnCopy.style.display = 'flex';
                const newBtnCopy = btnCopy.cloneNode(true);
                btnCopy.parentNode.replaceChild(newBtnCopy, btnCopy);
                
                newBtnCopy.addEventListener('click', () => {
                    navigator.clipboard.writeText(qrText)
                        .then(() => {
                            newBtnCopy.innerHTML = `<i data-lucide="check"></i> Copied!`;
                            lucide.createIcons();
                            setTimeout(() => {
                                newBtnCopy.innerHTML = `<i data-lucide="copy"></i> Copy Config Link`;
                                lucide.createIcons();
                            }, 2000);
                        })
                        .catch(err => {
                            alert('Failed to copy link: ' + err);
                        });
                });
            }
        }
    } else {
        badge.textContent = 'Disconnected';
        badge.style.background = 'rgba(239, 68, 68, 0.1)';
        badge.style.color = 'var(--accent-rose)';
        badge.style.borderColor = 'rgba(239, 68, 68, 0.2)';
        
        btnSync.setAttribute('disabled', 'true');
        if (syncDesc) syncDesc.textContent = 'Configure cloud database settings to fetch sales rep submissions.';
        
        if (qrContainer) {
            qrContainer.innerHTML = '<div id="qrcode-placeholder" style="color: #64748b; font-size: 0.7rem; font-weight: 500; text-align: center;">Save configuration to generate QR Code</div>';
        }
        if (linkContainer) {
            linkContainer.innerHTML = '';
        }
        const btnCopy = document.getElementById('btn-copy-config-link');
        if (btnCopy) btnCopy.style.display = 'none';
    }
}

function saveCloudConfigSetting() {
    let supabaseUrl = document.getElementById('cloud-supabase-url').value.trim();
    const supabaseKey = document.getElementById('cloud-supabase-key').value.trim();
    const portalUrl = document.getElementById('cloud-portal-url').value.trim() || 'mobile-entry.html';
    
    if (supabaseUrl && !supabaseUrl.startsWith('http://') && !supabaseUrl.startsWith('https://')) {
        supabaseUrl = 'https://' + supabaseUrl;
        document.getElementById('cloud-supabase-url').value = supabaseUrl;
    }
    
    if (!state.settings.cloud) {
        state.settings.cloud = {};
    }
    
    state.settings.cloud.supabaseUrl = supabaseUrl;
    state.settings.cloud.supabaseKey = supabaseKey;
    state.settings.cloud.portalUrl = portalUrl;
    
    saveSettingsToDb()
        .then(() => {
            alert('Cloud Sync configuration saved successfully!');
            updateCloudSyncUI();
        })
        .catch(err => {
            alert('Failed to save cloud config: ' + err);
        });
}

function syncCloudSubmissions() {
    const url = state.settings.cloud ? state.settings.cloud.supabaseUrl : '';
    const key = state.settings.cloud ? state.settings.cloud.supabaseKey : '';
    
    if (!url || !key) {
        alert('Please configure Supabase API URL and Key in the Settings tab first!');
        return;
    }
    
    const btnSync = document.getElementById('btn-sync-cloud');
    const syncIcon = document.getElementById('icon-cloud-sync');
    const syncTitle = document.getElementById('cloud-sync-title');
    
    btnSync.setAttribute('disabled', 'true');
    syncTitle.textContent = 'Syncing Cloud...';
    if (syncIcon) {
        syncIcon.classList.add('spinner');
        syncIcon.setAttribute('data-lucide', 'loader-2');
    }
    lucide.createIcons();
    
    const endpoint = `${url}/rest/v1/dsr_submissions?select=*`;
    
    fetch(endpoint, {
        method: 'GET',
        headers: {
            'Content-Type': 'application/json',
            'apikey': key,
            'Authorization': `Bearer ${key}`
        }
    })
    .then(response => {
        if (!response.ok) {
            return response.text().then(text => {
                throw new Error(text || 'Failed to fetch from cloud database');
            });
        }
        return response.json();
    })
    .then(submissions => {
        if (!submissions || submissions.length === 0) {
            alert('No new submissions found in the cloud.');
            resetSyncButton();
            return;
        }
        
        const newReports = [];
        const fetchedIds = [];
        let newlyRegisteredReps = [];
        
        submissions.forEach(sub => {
            if (sub.id !== undefined && sub.id !== null) {
                fetchedIds.push(sub.id);
            }
            const val = (sub.bottles * state.settings.prices.bottles) + 
                        (sub.pouches * state.settings.prices.pouches) + 
                        (sub.loose * state.settings.prices.loose);
                        
            const repVal = sub.reportedValue || val;
            const normalizedDist = normalizeDistributorName(sub.distributor) || 'Direct Retailer';
            const resolvedSender = resolveRegisteredRepName(sub.sender);
            
            if (ensureRepRegisteredInList(resolvedSender, 'Active')) {
                newlyRegisteredReps.push(resolvedSender);
            }
            
            newReports.push({
                date: sub.date,
                sender: resolvedSender,
                beat: sub.beat || 'General Route',
                distributor: normalizedDist,
                bottles: parseInt(sub.bottles) || 0,
                pouches: parseInt(sub.pouches) || 0,
                loose: parseInt(sub.loose) || 0,
                value: val,
                reportedValue: parseFloat(repVal) || 0,
                isValid: !!(sub.date && resolvedSender && sub.beat)
            });
        });
        
        const repRegPromise = newlyRegisteredReps.length > 0 ? saveSalesRepsListToDb() : Promise.resolve();
        
        const toInsert = [];
        const seenInBatch = new Set();
        
        newReports.forEach(newRep => {
            const senderNorm = resolveRegisteredRepName(newRep.sender).trim().toLowerCase();
            const beatNorm = (newRep.beat || '').trim().toLowerCase();
            const distNorm = normalizeDistributorName(newRep.distributor || '').trim().toLowerCase();
            const dateNorm = (newRep.date || '').trim();
            const b = parseInt(newRep.bottles) || 0;
            const p = parseInt(newRep.pouches) || 0;
            const l = parseInt(newRep.loose) || 0;
            
            const batchKey = `${dateNorm}|${senderNorm}|${beatNorm}|${distNorm}|${b}|${p}|${l}`;
            if (seenInBatch.has(batchKey)) return;
            seenInBatch.add(batchKey);
            
            const isDup = state.reports.some(oldRep => {
                const oldSender = resolveRegisteredRepName(oldRep.sender).trim().toLowerCase();
                const oldBeat = (oldRep.beat || '').trim().toLowerCase();
                const oldDist = normalizeDistributorName(oldRep.distributor || '').trim().toLowerCase();
                const oldDate = (oldRep.date || '').trim();
                const oldB = parseInt(oldRep.bottles) || 0;
                const oldP = parseInt(oldRep.pouches) || 0;
                const oldL = parseInt(oldRep.loose) || 0;
                
                return oldDate === dateNorm &&
                       oldSender === senderNorm &&
                       oldBeat === beatNorm &&
                       oldDist === distNorm &&
                       oldB === b &&
                       oldP === p &&
                       oldL === l;
            });
            
            if (!isDup) {
                toInsert.push(newRep);
            }
        });
        
        const savePromise = repRegPromise.then(() => toInsert.length > 0 ? saveReportsToDb(toInsert) : Promise.resolve());
        
        return savePromise.then(() => {
            const addedCount = toInsert.length;
            const deleteEndpoint = fetchedIds.length > 0
                ? `${url}/rest/v1/dsr_submissions?id=in.(${fetchedIds.join(',')})`
                : `${url}/rest/v1/dsr_submissions?id=not.is.null`;
            
            return fetch(deleteEndpoint, {
                method: 'DELETE',
                headers: {
                    'apikey': key,
                    'Authorization': `Bearer ${key}`
                }
            })
            .then(delResp => {
                if (!delResp.ok) {
                    console.error('Failed to clear submissions from cloud: ', delResp.statusText);
                }
                let msg = `Sync Complete! Fetched ${submissions.length} reports, successfully imported ${addedCount} new reports (skipped ${submissions.length - addedCount} duplicates).`;
                if (newlyRegisteredReps.length > 0) {
                    msg += `\n\nAuto-registered new representative(s): ${newlyRegisteredReps.join(', ')}`;
                }
                alert(msg);
                
                loadReportsFromDb().then(() => {
                    updateDashboard();
                    renderRepsLeaderboard();
                });
                resetSyncButton();
            });
        });
    })
    .catch(err => {
        alert('Sync failed: ' + err.message);
        resetSyncButton();
    });
    
    function resetSyncButton() {
        btnSync.removeAttribute('disabled');
        syncTitle.textContent = 'Fetch Mobile Submissions';
        if (syncIcon) {
            syncIcon.classList.remove('spinner');
            syncIcon.setAttribute('data-lucide', 'refresh-cw');
        }
        lucide.createIcons();
    }
}

function loadSalesRepsList() {
    if (!db) return Promise.reject('No database connection');
    return new Promise((resolve, reject) => {
        const tx = db.transaction('settings', 'readonly');
        const store = tx.objectStore('settings');
        const req = store.get('sales_reps_list');
        
        req.onsuccess = (e) => {
            if (e.target.result) {
                state.salesRepsList = e.target.result.value || {};
                renderSalesRepsRegistryTable();
                resolve();
            } else {
                saveSalesRepsListToDb().then(() => {
                    renderSalesRepsRegistryTable();
                    resolve();
                });
            }
        };
        req.onerror = (e) => reject(e.target.error);
    });
}

function saveSalesRepsListToDb() {
    if (!db) return Promise.reject('No database connection');
    return new Promise((resolve, reject) => {
        const tx = db.transaction('settings', 'readwrite');
        const store = tx.objectStore('settings');
        const req = store.put({ key: 'sales_reps_list', value: state.salesRepsList });
        
        req.onsuccess = () => {
            renderSalesRepsRegistryTable();
            populateFilterDropdowns();
            resolve();
        };
        req.onerror = (e) => reject(e.target.error);
    });
}

function renderSalesRepsRegistryTable() {
    const tbody = document.querySelector('#reps-registry-table tbody');
    if (!tbody) return;
    tbody.innerHTML = '';
    
    const reps = Object.keys(state.salesRepsList).sort();
    
    if (reps.length === 0) {
        tbody.innerHTML = `<tr><td colspan="3" style="text-align: center; color: var(--text-muted);">No sales reps registered.</td></tr>`;
        return;
    }
    
    reps.forEach(rep => {
        const status = state.salesRepsList[rep] || 'Active';
        const isActive = status === 'Active';
        const badgeColor = isActive ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)';
        const textColor = isActive ? 'var(--accent-emerald)' : 'var(--accent-rose)';
        const btnText = isActive ? 'Deactivate (Quit)' : 'Activate';
        const btnClass = isActive ? 'btn-danger' : 'btn-primary';
        
        const row = `
            <tr>
                <td style="font-weight: 500; color: var(--text-primary);">${rep}</td>
                <td>
                    <span class="badge" style="background: ${badgeColor}; color: ${textColor}; border: 1px solid ${textColor}40; padding: 2px 8px; border-radius: 12px; font-size: 0.75rem;">${status}</span>
                </td>
                <td style="text-align: right;">
                    <button class="btn ${btnClass} btn-sm btn-toggle-rep" data-rep="${rep}" style="font-size: 0.75rem; padding: 2px 8px;">${btnText}</button>
                </td>
            </tr>
        `;
        tbody.innerHTML += row;
    });
    
    // Bind toggle buttons
    document.querySelectorAll('.btn-toggle-rep').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const repName = e.target.getAttribute('data-rep');
            const currentStatus = state.salesRepsList[repName] || 'Active';
            const newStatus = currentStatus === 'Active' ? 'Inactive' : 'Active';
            state.salesRepsList[repName] = newStatus;
            
            saveSalesRepsListToDb().then(() => {
                syncSingleRepToSupabase(repName, newStatus);
            });
        });
    });
    
    lucide.createIcons();
}

async function syncSingleRepToSupabase(name, status, notifyOnError = false) {
    const url = state.settings.cloud ? state.settings.cloud.supabaseUrl : '';
    const key = state.settings.cloud ? state.settings.cloud.supabaseKey : '';
    
    if (!url || !key) return; // No cloud config saved
    
    try {
        const checkResp = await fetch(`${url}/rest/v1/sales_reps?name=eq.${encodeURIComponent(name)}&select=id`, {
            headers: {
                'apikey': key,
                'Authorization': `Bearer ${key}`
            }
        });
        
        if (checkResp.ok) {
            const data = await checkResp.json();
            if (data && data.length > 0) {
                // Update existing rep status
                const patchResp = await fetch(`${url}/rest/v1/sales_reps?id=eq.${data[0].id}`, {
                    method: 'PATCH',
                    headers: {
                        'Content-Type': 'application/json',
                        'apikey': key,
                        'Authorization': `Bearer ${key}`
                    },
                    body: JSON.stringify({ status: status })
                });
                if (!patchResp.ok) {
                    throw new Error(await patchResp.text() || patchResp.statusText);
                }
                console.log(`Updated ${name} (${status}) in Supabase.`);
                return;
            }
        }
        
        // Insert new rep
        const postResp = await fetch(`${url}/rest/v1/sales_reps`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'apikey': key,
                'Authorization': `Bearer ${key}`
            },
            body: JSON.stringify({ name: name, status: status })
        });
        if (!postResp.ok) {
            throw new Error(await postResp.text() || postResp.statusText);
        }
        console.log(`Successfully added ${name} (${status}) to Supabase.`);
    } catch (err) {
        console.error('Error syncing representative to Supabase:', err);
        if (notifyOnError) {
            alert(`Saved "${name}" locally, but cloud sync to mobile portal failed:\n${err.message}\n\nPlease check Supabase Settings and click "Sync Reps to Cloud".`);
        }
    }
}

async function syncAllRepsToSupabase() {
    const url = state.settings.cloud ? state.settings.cloud.supabaseUrl : '';
    const key = state.settings.cloud ? state.settings.cloud.supabaseKey : '';
    
    if (!url || !key) {
        alert('Please configure Supabase API URL and Key in the Settings tab first!');
        return;
    }
    
    const btn = document.getElementById('btn-sync-reps-cloud');
    if (btn) btn.disabled = true;
    
    try {
        // 1. Fetch current reps in Supabase (2-way merge + avoid unique constraint violations)
        const getResp = await fetch(`${url}/rest/v1/sales_reps?select=id,name,status`, {
            headers: {
                'apikey': key,
                'Authorization': `Bearer ${key}`
            }
        });
        
        if (!getResp.ok) {
            throw new Error(await getResp.text() || 'Failed to read sales_reps table from Supabase');
        }
        
        const existingReps = await getResp.json();
        const existingMap = new Map();
        let pulledFromCloud = [];
        
        existingReps.forEach(r => {
            if (r.name) {
                const cleanName = stripInvisibleChars(r.name).replace(/\s+/g, ' ').trim();
                existingMap.set(cleanName.toLowerCase(), r);
                if (!isRepInRegistry(cleanName)) {
                    state.salesRepsList[cleanName] = r.status || 'Active';
                    pulledFromCloud.push(cleanName);
                }
            }
        });
        
        if (pulledFromCloud.length > 0) {
            await saveSalesRepsListToDb();
            updateDashboard();
        }
        
        // 2. Push local reps to Supabase
        const reps = Object.keys(state.salesRepsList);
        const promises = [];
        
        for (const name of reps) {
            const status = state.salesRepsList[name] || 'Active';
            const norm = name.trim().toLowerCase();
            
            if (existingMap.has(norm)) {
                // Update status of existing rep
                const existing = existingMap.get(norm);
                promises.push(
                    fetch(`${url}/rest/v1/sales_reps?id=eq.${existing.id}`, {
                        method: 'PATCH',
                        headers: {
                            'Content-Type': 'application/json',
                            'apikey': key,
                            'Authorization': `Bearer ${key}`
                        },
                        body: JSON.stringify({ status: status })
                    }).then(async res => {
                        if (!res.ok) throw new Error(await res.text() || res.statusText);
                    })
                );
            } else {
                // Insert new rep
                promises.push(
                    fetch(`${url}/rest/v1/sales_reps`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'apikey': key,
                            'Authorization': `Bearer ${key}`
                        },
                        body: JSON.stringify({ name: name, status: status })
                    }).then(async res => {
                        if (!res.ok) throw new Error(await res.text() || res.statusText);
                    })
                );
            }
        }
        
        await Promise.all(promises);
        if (btn) btn.disabled = false;
        let msg = `Successfully synchronized all ${reps.length} Sales Representatives with Supabase cloud database!`;
        if (pulledFromCloud.length > 0) {
            msg += `\n\nAlso imported ${pulledFromCloud.length} rep(s) from cloud: ${pulledFromCloud.join(', ')}`;
        }
        alert(msg);
    } catch (err) {
        if (btn) btn.disabled = false;
        alert('Failed to sync reps: ' + err.message);
    }
}

// ==========================================
// DISTRIBUTOR CALLS & CRM HUB MODULE
// ==========================================

function renderCallsHub() {
    populateFilterDropdowns();

    // 1. Calculate & Render KPI Cards
    const totalCalls = state.calls.length;
    let fieldCalls = 0;
    let hoCalls = 0;
    let newLeads = 0;
    let pendingFollowups = 0;
    let overdueCount = 0;
    let dueTodayCount = 0;
    let convertedCount = 0;

    const todayStr = new Date().toISOString().split('T')[0];

    state.calls.forEach(c => {
        if (c.sender === 'Head Office') hoCalls++;
        else fieldCalls++;

        if (c.call_type === 'New Distributor Pitch' || (c.status && c.status.toLowerCase().includes('lead'))) {
            newLeads++;
        }

        if (c.status === 'Order Won / Converted' || (c.status && c.status.toLowerCase().includes('converted'))) {
            convertedCount++;
        }

        if (c.followup_date) {
            if (c.status !== 'Order Won / Converted' && c.status !== 'Not Interested / Price Issue') {
                pendingFollowups++;
                if (c.followup_date < todayStr) overdueCount++;
                else if (c.followup_date === todayStr) dueTodayCount++;
            }
        } else if (c.status === 'Follow-up Required') {
            pendingFollowups++;
        }
    });

    const elTotal = document.getElementById('kpi-total-calls');
    if (elTotal) elTotal.textContent = totalCalls.toLocaleString('en-IN');

    const elSub = document.getElementById('kpi-calls-sub');
    if (elSub) elSub.textContent = `${fieldCalls} Field • ${hoCalls} Head Office`;

    const elLeads = document.getElementById('kpi-new-leads');
    if (elLeads) elLeads.textContent = newLeads.toLocaleString('en-IN');

    const elFollowups = document.getElementById('kpi-pending-followups');
    if (elFollowups) elFollowups.textContent = pendingFollowups.toLocaleString('en-IN');

    const elFollowupsSub = document.getElementById('kpi-followups-sub');
    if (elFollowupsSub) elFollowupsSub.textContent = `${overdueCount} Overdue • ${dueTodayCount} Due Today`;

    const elConverted = document.getElementById('kpi-converted-calls');
    if (elConverted) elConverted.textContent = convertedCount.toLocaleString('en-IN');

    // 2. Render Target Progress & Directory Table
    renderTargetsProgress();
    renderCallsTable();
    lucide.createIcons();
}

function renderTargetsProgress() {
    const container = document.getElementById('reps-targets-progress-container');
    const monthSelect = document.getElementById('calls-target-month-select');
    if (!container || !monthSelect) return;

    const activeMonth = monthSelect.value || new Date().toISOString().substring(0, 7);
    container.innerHTML = '';

    const reps = Object.keys(state.salesRepsList).filter(r => state.salesRepsList[r] === 'Active').sort();

    if (reps.length === 0) {
        container.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: var(--text-muted); padding: 1rem;">No active representatives in registry.</div>`;
        return;
    }

    reps.forEach(rep => {
        // Find assigned target for this month
        const target = state.targets.find(t => t.rep_name === rep && t.month === activeMonth) || {
            target_calls: 20,
            target_leads: 5,
            target_revenue: 100000
        };

        // Calculate actual calls logged by this rep in this month
        const repMonthCalls = state.calls.filter(c => {
            const cRep = resolveRegisteredRepName(c.sender);
            return cRep === rep && c.date && c.date.startsWith(activeMonth);
        });

        const actualCalls = repMonthCalls.length;
        const actualLeads = repMonthCalls.filter(c => c.call_type === 'New Distributor Pitch' || (c.status && c.status.toLowerCase().includes('lead'))).length;
        const actualConverted = repMonthCalls.filter(c => c.status === 'Order Won / Converted' || (c.status && c.status.toLowerCase().includes('converted'))).length;

        const callsTarget = target.target_calls || 20;
        const callsPct = Math.min(100, Math.round((actualCalls / callsTarget) * 100));

        let barColor = 'var(--accent-indigo)';
        if (callsPct >= 100) barColor = 'var(--accent-emerald)';
        else if (callsPct >= 70) barColor = 'var(--accent-cyan)';
        else if (callsPct < 40) barColor = 'var(--accent-rose)';

        const card = document.createElement('div');
        card.style.background = 'rgba(15, 23, 42, 0.45)';
        card.style.border = '1px solid var(--border-color)';
        card.style.borderRadius = 'var(--radius-md)';
        card.style.padding = '1rem';
        card.style.display = 'flex';
        card.style.flexDirection = 'column';
        card.style.gap = '0.65rem';

        card.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: center;">
                <span style="font-weight: 600; color: var(--text-primary); font-size: 0.9rem;">${rep}</span>
                <span class="badge" style="background: ${barColor}20; color: ${barColor}; border: 1px solid ${barColor}40; font-size: 0.725rem; padding: 2px 8px; border-radius: 12px; font-weight: 700;">
                    ${callsPct}% Achieved
                </span>
            </div>
            
            <!-- Progress Bar -->
            <div style="background: rgba(255, 255, 255, 0.05); height: 8px; border-radius: 9999px; overflow: hidden;">
                <div style="background: ${barColor}; width: ${callsPct}%; height: 100%; border-radius: 9999px; transition: width 0.3s ease;"></div>
            </div>

            <div style="display: flex; justify-content: space-between; font-size: 0.775rem; color: var(--text-muted); margin-top: 0.1rem;">
                <div>Calls: <strong style="color: var(--text-primary);">${actualCalls}</strong> / ${callsTarget}</div>
                <div>Leads: <strong style="color: var(--accent-cyan);">${actualLeads}</strong> (Won: ${actualConverted})</div>
            </div>
        `;
        container.appendChild(card);
    });
}

function renderCallsTable() {
    const tbody = document.querySelector('#calls-directory-table tbody');
    const badge = document.getElementById('calls-count-badge');
    if (!tbody) return;
    tbody.innerHTML = '';

    const todayStr = new Date().toISOString().split('T')[0];

    // Filter calls
    const filtered = state.calls.filter(c => {
        // Search Filter
        if (state.callFilters.search) {
            const s = state.callFilters.search;
            const match = (c.distributor && c.distributor.toLowerCase().includes(s)) ||
                          (c.contact_person && c.contact_person.toLowerCase().includes(s)) ||
                          (c.phone && c.phone.toLowerCase().includes(s)) ||
                          (c.beat && c.beat.toLowerCase().includes(s)) ||
                          (c.notes && c.notes.toLowerCase().includes(s)) ||
                          (c.admin_remarks && c.admin_remarks.toLowerCase().includes(s));
            if (!match) return false;
        }

        // Rep Filter
        if (state.callFilters.rep !== 'all') {
            if (state.callFilters.rep === 'Head Office') {
                if (c.sender !== 'Head Office') return false;
            } else {
                if (resolveRegisteredRepName(c.sender) !== state.callFilters.rep) return false;
            }
        }

        // Call Type Filter
        if (state.callFilters.type !== 'all') {
            if (c.call_type !== state.callFilters.type) return false;
        }

        // Status Filter
        if (state.callFilters.status !== 'all') {
            if (c.status !== state.callFilters.status) return false;
        }

        return true;
    });

    if (badge) badge.textContent = `${filtered.length} Call${filtered.length === 1 ? '' : 's'}`;

    if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="10" style="text-align: center; color: var(--text-muted); padding: 2rem;">No distributor calls match your selected filters. Click <strong>+ Log / Assign Call</strong> to record a new visit!</td></tr>`;
        return;
    }

    filtered.forEach(call => {
        const tr = document.createElement('tr');

        // Date & Time formatting
        const dateParts = (call.date || '').split('-');
        const formattedDate = dateParts.length === 3 ? `${dateParts[2]}/${dateParts[1]}` : (call.date || '-');
        const formattedTime = call.time ? call.time.substring(0, 5) : '';

        // Caller Badge
        const isHO = call.sender === 'Head Office';
        const callerBadge = isHO
            ? `<span class="badge" style="background: rgba(139, 92, 246, 0.15); color: var(--accent-violet); border: 1px solid rgba(139, 92, 246, 0.3); padding: 3px 8px; border-radius: 8px; font-weight: 600; font-size: 0.75rem;"><i data-lucide="building" style="width: 12px; height: 12px; vertical-align: middle; margin-right: 2px;"></i> Head Office</span>`
            : `<span style="font-weight: 500; color: var(--text-primary); font-size: 0.85rem;">${call.sender || 'Sales Rep'}</span>`;

        // Contact Links (Phone & WhatsApp)
        const cleanPhone = (call.phone || '').replace(/[^\d]/g, '');
        let contactHtml = `<div style="font-weight: 500; color: var(--text-primary);">${call.contact_person || '-'}</div>`;
        if (cleanPhone) {
            const waNumber = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;
            contactHtml += `
                <div style="display: flex; align-items: center; gap: 0.4rem; margin-top: 0.2rem;">
                    <a href="tel:${cleanPhone}" style="color: var(--accent-cyan); text-decoration: none; font-size: 0.775rem; display: inline-flex; align-items: center; gap: 2px;">
                        <i data-lucide="phone" style="width: 11px; height: 11px;"></i> ${call.phone}
                    </a>
                    <a href="https://wa.me/${waNumber}" target="_blank" style="color: #25d366; text-decoration: none;" title="Open WhatsApp Chat">
                        <i data-lucide="message-circle" style="width: 12px; height: 12px;"></i>
                    </a>
                </div>
            `;
        }

        // Status badge styling
        let statusColor = 'var(--accent-indigo)';
        if (call.status === 'Order Won / Converted') statusColor = 'var(--accent-emerald)';
        else if (call.status === 'Follow-up Required') statusColor = 'var(--accent-amber)';
        else if (call.status === 'Samples Given') statusColor = 'var(--accent-cyan)';
        else if (call.status === 'Not Interested / Price Issue') statusColor = 'var(--accent-rose)';

        const statusBadge = `<span class="badge" style="background: ${statusColor}18; color: ${statusColor}; border: 1px solid ${statusColor}40; padding: 2px 8px; border-radius: 12px; font-size: 0.725rem; white-space: nowrap;">${call.status || 'Lead'}</span>`;

        // Follow-up column
        let followupHtml = `<span style="color: var(--text-muted);">-</span>`;
        if (call.followup_date) {
            const fDateParts = call.followup_date.split('-');
            const fDateFormatted = fDateParts.length === 3 ? `${fDateParts[2]}/${fDateParts[1]}` : call.followup_date;
            const fTime = call.followup_time ? ` ${call.followup_time}` : '';
            const isCompleted = call.status === 'Order Won / Converted' || call.status === 'Not Interested / Price Issue';

            if (isCompleted) {
                followupHtml = `<span style="color: var(--text-muted); font-size: 0.75rem;">Done &bull; ${fDateFormatted}</span>`;
            } else if (call.followup_date < todayStr) {
                followupHtml = `<span class="badge" style="background: rgba(244, 63, 94, 0.15); color: var(--accent-rose); border: 1px solid rgba(244, 63, 94, 0.3); padding: 2px 6px; border-radius: 6px; font-size: 0.725rem; font-weight: 600;"><i data-lucide="alert-circle" style="width: 11px; height: 11px; vertical-align: middle;"></i> Overdue (${fDateFormatted})</span>`;
            } else if (call.followup_date === todayStr) {
                followupHtml = `<span class="badge" style="background: rgba(245, 158, 11, 0.15); color: var(--accent-amber); border: 1px solid rgba(245, 158, 11, 0.3); padding: 2px 6px; border-radius: 6px; font-size: 0.725rem; font-weight: 600;"><i data-lucide="clock" style="width: 11px; height: 11px; vertical-align: middle;"></i> Today${fTime}</span>`;
            } else {
                followupHtml = `<span style="color: var(--accent-cyan); font-size: 0.775rem; font-weight: 500;">${fDateFormatted}${fTime}</span>`;
            }
        }

        // Attachment column
        let attachmentHtml = `<span style="color: var(--text-muted);">-</span>`;
        if (call.attachment_data) {
            const isPdf = call.attachment_type === 'application/pdf' || (call.attachment_name && call.attachment_name.toLowerCase().endsWith('.pdf'));
            attachmentHtml = `
                <button class="btn btn-secondary btn-sm" onclick="openAttachmentModal(${call.id})" style="padding: 2px 7px; font-size: 0.725rem; display: inline-flex; align-items: center; gap: 4px;">
                    <i data-lucide="${isPdf ? 'file-text' : 'image'}" style="width: 12px; height: 12px; color: ${isPdf ? 'var(--accent-rose)' : 'var(--accent-cyan)'};"></i>
                    <span>${isPdf ? 'PDF' : 'Card Photo'}</span>
                </button>
            `;
        }

        // Remarks & Notes snippet
        let remarksSnippet = `<div style="max-width: 220px; font-size: 0.8rem; color: var(--text-secondary); line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${(call.notes || '').replace(/"/g, '&quot;')}">${call.notes || '-'}</div>`;
        if (call.admin_remarks) {
            const remarksArr = call.admin_remarks.split('\n').filter(r => r.trim());
            if (remarksArr.length > 0) {
                const latest = remarksArr[remarksArr.length - 1];
                remarksSnippet += `<div style="max-width: 220px; font-size: 0.725rem; color: var(--accent-violet); margin-top: 0.2rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${latest.replace(/"/g, '&quot;')}"><strong>HO:</strong> ${latest}</div>`;
            }
        }

        tr.innerHTML = `
            <td style="font-size: 0.8rem; white-space: nowrap;">
                <div style="font-weight: 600; color: var(--text-primary);">${formattedDate}</div>
                <div style="color: var(--text-muted); font-size: 0.725rem;">${formattedTime}</div>
            </td>
            <td>${callerBadge}</td>
            <td>
                <div style="font-weight: 600; color: var(--text-primary); font-size: 0.875rem;">${call.distributor}</div>
                <div style="font-size: 0.75rem; color: var(--text-muted);">${call.beat || '-'}</div>
            </td>
            <td>${contactHtml}</td>
            <td style="font-size: 0.8rem; color: var(--text-secondary); white-space: nowrap;">${call.call_type || 'Visit'}</td>
            <td>${statusBadge}</td>
            <td>${followupHtml}</td>
            <td>${attachmentHtml}</td>
            <td>${remarksSnippet}</td>
            <td style="text-align: right; white-space: nowrap;">
                <button class="btn btn-primary btn-sm" onclick="openFollowupModal(${call.id})" style="padding: 2px 8px; font-size: 0.75rem;" title="Update remarks & follow-up">
                    <i data-lucide="message-square" style="width: 12px; height: 12px; vertical-align: middle;"></i> Follow-up
                </button>
                <button class="btn btn-secondary btn-sm" onclick="openAssignModal(${call.id})" style="padding: 2px 6px; font-size: 0.75rem;" title="Edit details">
                    <i data-lucide="edit-2" style="width: 12px; height: 12px;"></i>
                </button>
                <button class="btn btn-danger btn-sm" onclick="deleteCall(${call.id})" style="padding: 2px 6px; font-size: 0.75rem;" title="Delete call">
                    <i data-lucide="trash-2" style="width: 12px; height: 12px;"></i>
                </button>
            </td>
        `;
        tbody.appendChild(tr);
    });

    lucide.createIcons();
}

// ==========================================
// CALLS MODALS & CRM HANDLERS
// ==========================================

window.openAssignModal = function(editId = null) {
    populateFilterDropdowns();
    const modal = document.getElementById('modal-assign-call');
    const title = document.getElementById('assign-modal-title');
    const form = document.getElementById('form-assign-call');
    form.reset();

    document.getElementById('assign-call-id').value = editId || '';

    if (editId) {
        const call = state.calls.find(c => c.id === editId);
        if (call) {
            title.textContent = 'Edit Distributor Call Details';
            document.getElementById('assign-call-rep').value = call.sender || 'Head Office';
            document.getElementById('assign-call-type').value = call.call_type || 'New Distributor Pitch';
            document.getElementById('assign-call-date').value = call.date || '';
            document.getElementById('assign-call-time').value = call.time || '11:00';
            document.getElementById('assign-call-distributor').value = call.distributor || '';
            document.getElementById('assign-call-beat').value = call.beat || '';
            document.getElementById('assign-call-contact').value = call.contact_person || '';
            document.getElementById('assign-call-phone').value = call.phone || '';
            document.getElementById('assign-call-status').value = call.status || 'Lead / Initial Discussion';
            document.getElementById('assign-call-value').value = call.target_value || '';
            document.getElementById('assign-call-notes').value = call.notes || '';

            const hasFollowup = !!call.followup_date;
            document.getElementById('assign-call-followup-check').checked = hasFollowup;
            const container = document.getElementById('assign-followup-inputs');
            if (hasFollowup) {
                container.classList.remove('hidden');
                document.getElementById('assign-call-followup-date').value = call.followup_date;
                document.getElementById('assign-call-followup-time').value = call.followup_time || '11:00';
            } else {
                container.classList.add('hidden');
            }
        }
    } else {
        title.textContent = 'Log / Assign Distributor Call';
        const d = new Date();
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        document.getElementById('assign-call-date').value = `${y}-${m}-${day}`;
        document.getElementById('assign-call-time').value = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        document.getElementById('assign-call-followup-check').checked = false;
        document.getElementById('assign-followup-inputs').classList.add('hidden');
    }

    modal.classList.add('active');
    lucide.createIcons();
};

window.closeAssignModal = function() {
    const modal = document.getElementById('modal-assign-call');
    if (modal) modal.classList.remove('active');
};

function saveAssignedCall() {
    const editIdStr = document.getElementById('assign-call-id').value;
    const editId = editIdStr ? parseInt(editIdStr) : null;

    const rep = document.getElementById('assign-call-rep').value;
    const type = document.getElementById('assign-call-type').value;
    const date = document.getElementById('assign-call-date').value;
    const time = document.getElementById('assign-call-time').value;
    const distributor = document.getElementById('assign-call-distributor').value.trim();
    const beat = document.getElementById('assign-call-beat').value.trim();
    const contact = document.getElementById('assign-call-contact').value.trim();
    const phone = document.getElementById('assign-call-phone').value.trim();
    const status = document.getElementById('assign-call-status').value;
    const targetValue = parseFloat(document.getElementById('assign-call-value').value) || 0;
    const notes = document.getElementById('assign-call-notes').value.trim();

    if (!distributor || !date || !notes) {
        alert('Please fill in required fields: Distributor Name, Visit Date, and Meeting Notes.');
        return;
    }

    const followupChecked = document.getElementById('assign-call-followup-check').checked;
    const followupDate = followupChecked ? document.getElementById('assign-call-followup-date').value : '';
    const followupTime = followupChecked ? document.getElementById('assign-call-followup-time').value : '';

    const fileInput = document.getElementById('assign-call-file');
    const existingCall = editId ? state.calls.find(c => c.id === editId) : null;

    const callPayload = {
        sender: rep,
        call_type: type,
        date: date,
        time: time,
        distributor: distributor,
        beat: beat,
        contact_person: contact,
        phone: phone,
        status: status,
        target_value: targetValue,
        notes: notes,
        followup_date: followupDate,
        followup_time: followupTime,
        attachment_data: existingCall ? existingCall.attachment_data : null,
        attachment_name: existingCall ? existingCall.attachment_name : '',
        attachment_type: existingCall ? existingCall.attachment_type : '',
        admin_remarks: existingCall ? existingCall.admin_remarks : '',
        created_at: existingCall ? existingCall.created_at : new Date().toISOString()
    };

    if (editId) callPayload.id = editId;

    const finalizeSave = () => {
        saveCallsToDb([callPayload]).then(() => {
            syncCallToSupabase(callPayload);
            closeAssignModal();
            renderCallsHub();
        });
    };

    if (fileInput && fileInput.files && fileInput.files.length > 0) {
        const file = fileInput.files[0];
        const isImage = file.type.startsWith('image/');
        const reader = new FileReader();

        if (isImage) {
            reader.onload = (e) => {
                const img = new Image();
                img.onload = () => {
                    const canvas = document.createElement('canvas');
                    const maxDim = 1200;
                    let w = img.width, h = img.height;
                    if (w > maxDim || h > maxDim) {
                        if (w > h) { h = Math.round((h * maxDim) / w); w = maxDim; }
                        else { w = Math.round((w * maxDim) / h); h = maxDim; }
                    }
                    canvas.width = w; canvas.height = h;
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, w, h);
                    callPayload.attachment_data = canvas.toDataURL('image/jpeg', 0.75);
                    callPayload.attachment_name = file.name;
                    callPayload.attachment_type = 'image/jpeg';
                    finalizeSave();
                };
                img.src = e.target.result;
            };
            reader.readAsDataURL(file);
        } else {
            reader.onload = (e) => {
                callPayload.attachment_data = e.target.result;
                callPayload.attachment_name = file.name;
                callPayload.attachment_type = file.type || 'application/pdf';
                finalizeSave();
            };
            reader.readAsDataURL(file);
        }
    } else {
        finalizeSave();
    }
}

window.openFollowupModal = function(callId) {
    const call = state.calls.find(c => c.id === callId);
    if (!call) return;

    document.getElementById('followup-call-id').value = call.id;
    document.getElementById('followup-info-distributor').textContent = call.distributor;
    document.getElementById('followup-info-location').textContent = `${call.beat || '-'} • Date: ${call.date || '-'}`;
    document.getElementById('followup-info-contact').textContent = call.contact_person || '-';
    document.getElementById('followup-info-phone').textContent = call.phone || '-';
    document.getElementById('followup-info-rep').textContent = call.sender || '-';
    document.getElementById('followup-info-status').textContent = call.status || 'Lead';

    const historyBox = document.getElementById('followup-history-container');
    historyBox.innerHTML = '';

    // Original discussion notes
    const initDiv = document.createElement('div');
    initDiv.style.borderBottom = '1px dashed var(--border-color)';
    initDiv.style.paddingBottom = '0.5rem';
    initDiv.innerHTML = `
        <div style="color: var(--text-muted); font-size: 0.725rem;">[Initial Field Visit - ${call.sender}]:</div>
        <div style="color: var(--text-primary); margin-top: 2px;">${call.notes || '-'}</div>
    `;
    historyBox.appendChild(initDiv);

    // Past admin remarks
    if (call.admin_remarks) {
        const lines = call.admin_remarks.split('\n').filter(l => l.trim());
        lines.forEach(line => {
            const rDiv = document.createElement('div');
            rDiv.style.background = 'rgba(99, 102, 241, 0.08)';
            rDiv.style.borderLeft = '3px solid var(--accent-indigo)';
            rDiv.style.padding = '0.4rem 0.6rem';
            rDiv.style.borderRadius = '4px';
            rDiv.style.color = 'var(--text-primary)';
            rDiv.textContent = line;
            historyBox.appendChild(rDiv);
        });
    }

    document.getElementById('followup-new-remark').value = '';
    document.getElementById('followup-update-status').value = call.status || 'Follow-up Required';
    document.getElementById('followup-update-value').value = call.target_value || '';
    document.getElementById('followup-update-date').value = call.followup_date || '';
    document.getElementById('followup-update-time').value = call.followup_time || '11:00';

    const modal = document.getElementById('modal-followup-call');
    modal.classList.add('active');
    lucide.createIcons();
};

window.closeFollowupModal = function() {
    const modal = document.getElementById('modal-followup-call');
    if (modal) modal.classList.remove('active');
};

function saveFollowupUpdate() {
    const callId = parseInt(document.getElementById('followup-call-id').value);
    const call = state.calls.find(c => c.id === callId);
    if (!call) return;

    const newRemark = document.getElementById('followup-new-remark').value.trim();
    const newStatus = document.getElementById('followup-update-status').value;
    const newValue = parseFloat(document.getElementById('followup-update-value').value) || 0;
    const newDate = document.getElementById('followup-update-date').value;
    const newTime = document.getElementById('followup-update-time').value;

    let updatedRemarks = call.admin_remarks || '';
    if (newRemark) {
        const now = new Date();
        const dStr = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        const entry = `[${dStr} Head Office]: ${newRemark}`;
        updatedRemarks = updatedRemarks ? `${updatedRemarks}\n${entry}` : entry;
    }

    const updates = {
        status: newStatus,
        target_value: newValue,
        followup_date: newDate,
        followup_time: newTime,
        admin_remarks: updatedRemarks,
        updated_at: new Date().toISOString()
    };

    updateCallInDb(callId, updates).then(() => {
        const fullCall = Object.assign({}, call, updates);
        syncCallToSupabase(fullCall);
        closeFollowupModal();
        renderCallsHub();
    });
}

window.openSetTargetsModal = function() {
    populateFilterDropdowns();
    const modal = document.getElementById('modal-set-targets');
    const monthInput = document.getElementById('target-month-input');
    const curMonth = document.getElementById('calls-target-month-select').value || new Date().toISOString().substring(0, 7);
    monthInput.value = curMonth;

    const repSelect = document.getElementById('target-rep-select');
    const rep = repSelect.value;
    const existing = state.targets.find(t => t.rep_name === rep && t.month === curMonth);

    document.getElementById('target-calls-input').value = existing ? existing.target_calls : 20;
    document.getElementById('target-leads-input').value = existing ? existing.target_leads : 5;
    document.getElementById('target-revenue-input').value = existing ? existing.target_revenue : 100000;

    repSelect.onchange = () => {
        const r = repSelect.value;
        const m = monthInput.value;
        const ex = state.targets.find(t => t.rep_name === r && t.month === m);
        document.getElementById('target-calls-input').value = ex ? ex.target_calls : 20;
        document.getElementById('target-leads-input').value = ex ? ex.target_leads : 5;
        document.getElementById('target-revenue-input').value = ex ? ex.target_revenue : 100000;
    };

    modal.classList.add('active');
    lucide.createIcons();
};

window.closeSetTargetsModal = function() {
    const modal = document.getElementById('modal-set-targets');
    if (modal) modal.classList.remove('active');
};

function saveTarget() {
    const rep = document.getElementById('target-rep-select').value;
    const month = document.getElementById('target-month-input').value;
    const calls = parseInt(document.getElementById('target-calls-input').value) || 20;
    const leads = parseInt(document.getElementById('target-leads-input').value) || 5;
    const rev = parseFloat(document.getElementById('target-revenue-input').value) || 0;

    if (!rep || !month) {
        alert('Please select representative and month.');
        return;
    }

    const payload = {
        rep_name: rep,
        month: month,
        target_calls: calls,
        target_leads: leads,
        target_revenue: rev,
        updated_at: new Date().toISOString()
    };

    saveTargetToDb(payload).then(() => {
        syncTargetToSupabase(payload);
        closeSetTargetsModal();
        renderTargetsProgress();
    });
}

window.openAttachmentModal = function(callId) {
    const call = state.calls.find(c => c.id === callId);
    if (!call || !call.attachment_data) return;

    const modal = document.getElementById('modal-view-attachment');
    const title = document.getElementById('attachment-modal-title');
    const img = document.getElementById('attachment-modal-img');
    const pdfBox = document.getElementById('attachment-modal-pdf');
    const pdfName = document.getElementById('attachment-modal-pdf-name');
    const pdfLink = document.getElementById('attachment-modal-pdf-link');

    title.textContent = `Visiting Card: ${call.distributor} (${call.attachment_name || 'Document'})`;

    const isPdf = call.attachment_type === 'application/pdf' || (call.attachment_name && call.attachment_name.toLowerCase().endsWith('.pdf'));

    if (isPdf) {
        img.style.display = 'none';
        pdfBox.style.display = 'flex';
        pdfName.textContent = call.attachment_name || 'Document.pdf';
        pdfLink.href = call.attachment_data;
        pdfLink.download = call.attachment_name || 'Document.pdf';
    } else {
        pdfBox.style.display = 'none';
        img.style.display = 'block';
        img.src = call.attachment_data;
    }

    modal.classList.add('active');
    lucide.createIcons();
};

window.closeAttachmentModal = function() {
    const modal = document.getElementById('modal-view-attachment');
    if (modal) modal.classList.remove('active');
};

window.deleteCall = function(callId) {
    if (!confirm('Are you sure you want to delete this distributor call record?')) return;
    deleteCallFromDb(callId).then(() => {
        renderCallsHub();
    });
};

function syncCallToSupabase(call) {
    const url = state.settings.cloud ? state.settings.cloud.supabaseUrl : '';
    const key = state.settings.cloud ? state.settings.cloud.supabaseKey : '';
    if (!url || !key) return;

    const endpoint = `${url}/rest/v1/distributor_calls`;
    fetch(endpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'apikey': key,
            'Authorization': `Bearer ${key}`,
            'Prefer': 'return=representation'
        },
        body: JSON.stringify(call)
    }).catch(err => console.error('Cloud call sync error:', err));
}

function syncTargetToSupabase(target) {
    const url = state.settings.cloud ? state.settings.cloud.supabaseUrl : '';
    const key = state.settings.cloud ? state.settings.cloud.supabaseKey : '';
    if (!url || !key) return;

    const endpoint = `${url}/rest/v1/sales_targets`;
    fetch(endpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'apikey': key,
            'Authorization': `Bearer ${key}`
        },
        body: JSON.stringify(target)
    }).catch(err => console.error('Cloud target sync error:', err));
}

function syncCloudCalls() {
    const url = state.settings.cloud ? state.settings.cloud.supabaseUrl : '';
    const key = state.settings.cloud ? state.settings.cloud.supabaseKey : '';

    if (!url || !key) {
        alert('Please configure Supabase API URL and Key in Settings first!');
        return;
    }

    const btn = document.getElementById('btn-sync-calls-cloud');
    const icon = document.getElementById('icon-calls-sync');
    if (btn) btn.disabled = true;
    if (icon) icon.classList.add('spinner');

    const endpoint = `${url}/rest/v1/distributor_calls?select=*`;

    fetch(endpoint, {
        method: 'GET',
        headers: {
            'Content-Type': 'application/json',
            'apikey': key,
            'Authorization': `Bearer ${key}`
        }
    })
    .then(resp => {
        if (!resp.ok) {
            return resp.text().then(t => { throw new Error(t || 'Failed to fetch cloud calls'); });
        }
        return resp.json();
    })
    .then(calls => {
        if (!calls || calls.length === 0) {
            alert('No new distributor calls found in the cloud.');
            resetSyncCallsBtn();
            return;
        }

        let newCount = 0;
        const toSave = [];
        let repAdded = false;

        calls.forEach(c => {
            const resolvedSender = c.sender === 'Head Office' ? 'Head Office' : resolveRegisteredRepName(c.sender);
            if (ensureRepRegisteredInList(resolvedSender, 'Active')) {
                repAdded = true;
            }
            const normalizedCall = Object.assign({}, c, { sender: resolvedSender });

            const isDup = state.calls.some(existing =>
                existing.date === normalizedCall.date &&
                existing.time === normalizedCall.time &&
                existing.distributor === normalizedCall.distributor &&
                resolveRegisteredRepName(existing.sender) === resolvedSender
            );

            if (!isDup) {
                newCount++;
                toSave.push(normalizedCall);
            }
        });

        const regPromise = repAdded ? saveSalesRepsListToDb() : Promise.resolve();

        if (toSave.length > 0) {
            regPromise.then(() => saveCallsToDb(toSave)).then(() => {
                alert(`Sync Complete! Fetched ${calls.length} calls from cloud, imported ${newCount} new calls.`);
                renderCallsHub();
                resetSyncCallsBtn();
            });
        } else {
            regPromise.then(() => {
                alert(`Fetched ${calls.length} calls from cloud. All were already imported (0 new duplicates).`);
                if (repAdded) renderCallsHub();
                resetSyncCallsBtn();
            });
        }
    })
    .catch(err => {
        alert('Cloud calls sync failed: ' + err.message);
        resetSyncCallsBtn();
    });

    function resetSyncCallsBtn() {
        if (btn) btn.disabled = false;
        if (icon) icon.classList.remove('spinner');
        lucide.createIcons();
    }
}

