const fs = require('fs');
const path = require('path');

let app = null;
let firestoreDb = null;
let useFirebase = false;

// 1. Try to load firebase-admin and initialize
let initializeApp, cert, getFirestore;
try {
  const firebaseApp = require('firebase-admin/app');
  const firebaseFirestore = require('firebase-admin/firestore');
  initializeApp = firebaseApp.initializeApp;
  cert = firebaseApp.cert;
  getFirestore = firebaseFirestore.getFirestore;
} catch (e) {
  // Not installed yet
}

function findServiceAccountKey() {
  const defaultPath = path.join(__dirname, 'serviceAccountKey.json');
  if (fs.existsSync(defaultPath)) return defaultPath;
  
  try {
    const files = fs.readdirSync(__dirname);
    const matched = files.find(f => f.endsWith('.json') && f.includes('firebase-adminsdk'));
    if (matched) {
      return path.join(__dirname, matched);
    }
  } catch (e) {}
  return null;
}

function initFirebase() {
  if (!initializeApp || !cert || !getFirestore) return;
  
  const resolvedKeyPath = findServiceAccountKey();
  const hasEnv = process.env.FIREBASE_CONFIG || process.env.GOOGLE_APPLICATION_CREDENTIALS;
  
  if (resolvedKeyPath || hasEnv) {
    try {
      if (resolvedKeyPath) {
        const serviceAccount = require(resolvedKeyPath);
        app = initializeApp({
          credential: cert(serviceAccount)
        });
        console.log(`Firebase initialized with key: ${path.basename(resolvedKeyPath)}`);
      } else {
        app = initializeApp();
        console.log('Firebase initialized with environment variables.');
      }
      firestoreDb = getFirestore();
      useFirebase = true;
      console.log('Connected to Firestore.');
    } catch (err) {
      console.error('Failed to initialize Firebase Admin SDK. Falling back to local JSON database.', err);
    }
  }
}

// Try initializing
initFirebase();

if (!useFirebase) {
  console.log('Using local JSON database (Mock mode). To use Firebase, add "serviceAccountKey.json" in this directory.');
}

// 2. Local JSON database fallback
const DB_PATH = path.join(__dirname, 'db.json');
let localData = {
  users: [],
  profiles: [],
  transactions: []
};

function loadLocalDB() {
  if (fs.existsSync(DB_PATH)) {
    try {
      const raw = fs.readFileSync(DB_PATH, 'utf8');
      localData = JSON.parse(raw);
      localData.users = localData.users || [];
      localData.profiles = localData.profiles || [];
      localData.transactions = localData.transactions || [];
    } catch (err) {
      console.error('Error loading mock database file. Starting fresh.', err);
    }
  } else {
    saveLocalDB();
  }
}

function saveLocalDB() {
  try {
    fs.writeFileSync(DB_PATH, JSON.stringify(localData, null, 2), 'utf8');
  } catch (err) {
    console.error('Error saving mock database file:', err);
  }
}

if (!useFirebase) {
  loadLocalDB();
}

module.exports = {
  // Force re-initialization check (e.g. if key is uploaded later)
  checkFirebaseInit() {
    if (!useFirebase) {
      try {
        const firebaseApp = require('firebase-admin/app');
        const firebaseFirestore = require('firebase-admin/firestore');
        initializeApp = firebaseApp.initializeApp;
        cert = firebaseApp.cert;
        getFirestore = firebaseFirestore.getFirestore;
        initFirebase();
      } catch (e) {}
    }
    return useFirebase;
  },

  // USERS
  async getUsers() {
    if (useFirebase) {
      const snapshot = await firestoreDb.collection('users').get();
      return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    } else {
      return localData.users;
    }
  },

  async getUserById(id) {
    if (useFirebase) {
      const doc = await firestoreDb.collection('users').doc(id).get();
      return doc.exists ? { id: doc.id, ...doc.data() } : null;
    } else {
      return localData.users.find(u => u.id === id) || null;
    }
  },

  async getUserByUsername(username) {
    if (useFirebase) {
      const snapshot = await firestoreDb.collection('users').where('username', '==', username).limit(1).get();
      return snapshot.empty ? null : { id: snapshot.docs[0].id, ...snapshot.docs[0].data() };
    } else {
      return localData.users.find(u => u.username.toLowerCase() === username.toLowerCase()) || null;
    }
  },

  async getUserByTelegramChatId(chatId) {
    if (useFirebase) {
      const snapshot = await firestoreDb.collection('users').where('telegram_chat_id', '==', chatId).limit(1).get();
      return snapshot.empty ? null : { id: snapshot.docs[0].id, ...snapshot.docs[0].data() };
    } else {
      return localData.users.find(u => u.telegram_chat_id === chatId) || null;
    }
  },

  async getUserByTelegramUsername(username) {
    if (useFirebase) {
      const snapshot = await firestoreDb.collection('users').where('telegram_username', '==', username).limit(1).get();
      return snapshot.empty ? null : { id: snapshot.docs[0].id, ...snapshot.docs[0].data() };
    } else {
      return localData.users.find(u => u.telegram_username && u.telegram_username.toLowerCase() === username.toLowerCase()) || null;
    }
  },

  async createUser(user) {
    const id = 'usr_' + Math.random().toString(36).substring(2, 11);
    const newUser = {
      id,
      created_at: new Date().toISOString(),
      ...user
    };

    if (useFirebase) {
      const { id: _, ...dbObj } = newUser;
      await firestoreDb.collection('users').doc(id).set(dbObj);
    } else {
      localData.users.push(newUser);
      saveLocalDB();
    }
    return newUser;
  },

  // PROFILES
  async getProfileByUserId(userId) {
    if (useFirebase) {
      const snapshot = await firestoreDb.collection('profiles').where('user_id', '==', userId).limit(1).get();
      return snapshot.empty ? null : { id: snapshot.docs[0].id, ...snapshot.docs[0].data() };
    } else {
      return localData.profiles.find(p => p.user_id === userId) || null;
    }
  },

  async getProfileByProfileId(profileId) {
    if (useFirebase) {
      const snapshot = await firestoreDb.collection('profiles').where('profile_id', '==', profileId).limit(1).get();
      return snapshot.empty ? null : { id: snapshot.docs[0].id, ...snapshot.docs[0].data() };
    } else {
      return localData.profiles.find(p => p.profile_id === profileId) || null;
    }
  },

  async getProfileByGroupChatId(groupChatId) {
    if (useFirebase) {
      const snapshot = await firestoreDb.collection('profiles').where('telegram_group_chat_id', '==', groupChatId).limit(1).get();
      return snapshot.empty ? null : { id: snapshot.docs[0].id, ...snapshot.docs[0].data() };
    } else {
      return localData.profiles.find(p => p.telegram_group_chat_id === groupChatId) || null;
    }
  },

  async saveProfile(profile) {
    if (useFirebase) {
      const snapshot = await firestoreDb.collection('profiles').where('user_id', '==', profile.user_id).limit(1).get();
      if (!snapshot.empty) {
        const docRef = snapshot.docs[0].ref;
        await docRef.update({ ...profile, updated_at: new Date().toISOString() });
      } else {
        const docId = 'prof_' + Math.random().toString(36).substring(2, 11);
        await firestoreDb.collection('profiles').doc(docId).set({
          profile_id: 'IZn' + Math.random().toString(36).substring(2, 11) + Math.random().toString(36).substring(2, 11),
          secret_key: 'sk_' + Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          plan: 'free',
          plan_expires_at: null,
          ...profile
        });
      }
      return this.getProfileByUserId(profile.user_id);
    } else {
      const index = localData.profiles.findIndex(p => p.user_id === profile.user_id);
      if (index >= 0) {
        localData.profiles[index] = { ...localData.profiles[index], ...profile, updated_at: new Date().toISOString() };
      } else {
        localData.profiles.push({
          profile_id: 'IZn' + Math.random().toString(36).substring(2, 11) + Math.random().toString(36).substring(2, 11),
          secret_key: 'sk_' + Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          plan: 'free',
          plan_expires_at: null,
          ...profile
        });
      }
      saveLocalDB();
      return this.getProfileByUserId(profile.user_id);
    }
  },

  // TRANSACTIONS
  async getTransactionsByUserId(userId) {
    const profile = await this.getProfileByUserId(userId);
    if (!profile) return [];

    if (useFirebase) {
      const snapshot = await firestoreDb.collection('transactions').where('profile_id', '==', profile.profile_id).get();
      return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    } else {
      return localData.transactions.filter(t => t.profile_id === profile.profile_id);
    }
  },

  async getTransactionById(id) {
    if (useFirebase) {
      const doc = await firestoreDb.collection('transactions').doc(id).get();
      return doc.exists ? { id: doc.id, ...doc.data() } : null;
    } else {
      return localData.transactions.find(t => t.id === id) || null;
    }
  },

  async getTransactionByClientTxId(clientTxId, profileId) {
    if (useFirebase) {
      const snapshot = await firestoreDb.collection('transactions')
        .where('client_transaction_id', '==', clientTxId)
        .where('profile_id', '==', profileId)
        .limit(1).get();
      return snapshot.empty ? null : { id: snapshot.docs[0].id, ...snapshot.docs[0].data() };
    } else {
      return localData.transactions.find(t => t.client_transaction_id === clientTxId && t.profile_id === profileId) || null;
    }
  },

  async getTodayTransactionCount(profileId) {
    const todayStr = new Date().toISOString().substring(0, 10);
    if (useFirebase) {
      const snapshot = await firestoreDb.collection('transactions')
        .where('profile_id', '==', profileId)
        .get();
      const docs = snapshot.docs.map(doc => doc.data());
      return docs.filter(t => t.created_at && t.created_at.startsWith(todayStr)).length;
    } else {
      return localData.transactions.filter(t => t.profile_id === profileId && t.created_at.startsWith(todayStr)).length;
    }
  },

  async createTransaction(tx) {
    const id = 'tx_' + Math.random().toString(36).substring(2, 11);
    const newTx = {
      id,
      status: 'PENDING',
      created_at: new Date().toISOString(),
      ...tx
    };

    if (useFirebase) {
      const { id: _, ...dbObj } = newTx;
      await firestoreDb.collection('transactions').doc(id).set(dbObj);
    } else {
      localData.transactions.push(newTx);
      saveLocalDB();
    }
    return newTx;
  },

  async updateTransaction(id, updates) {
    if (useFirebase) {
      await firestoreDb.collection('transactions').doc(id).update({ ...updates, updated_at: new Date().toISOString() });
      const doc = await firestoreDb.collection('transactions').doc(id).get();
      return { id: doc.id, ...doc.data() };
    } else {
      const index = localData.transactions.findIndex(t => t.id === id);
      if (index >= 0) {
        localData.transactions[index] = { ...localData.transactions[index], ...updates, updated_at: new Date().toISOString() };
        saveLocalDB();
        return localData.transactions[index];
      }
      return null;
    }
  },

  // ADMIN
  async getAllTransactions() {
    if (useFirebase) {
      const snapshot = await firestoreDb.collection('transactions').get();
      // For global view we also want username, we can map them in server.js
      return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    } else {
      return localData.transactions;
    }
  },

  async getAllUsers() {
    if (useFirebase) {
      const snapshot = await firestoreDb.collection('users').get();
      const users = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      // Match profiles for active links
      const profilesSnapshot = await firestoreDb.collection('profiles').get();
      const profiles = profilesSnapshot.docs.map(doc => doc.data());
      
      return users.map(u => {
        const prof = profiles.find(p => p.user_id === u.id);
        return {
          ...u,
          aba_pay_link: prof ? prof.aba_pay_link : null
        };
      });
    } else {
      return localData.users.map(u => {
        const prof = localData.profiles.find(p => p.user_id === u.id);
        return {
          ...u,
          aba_pay_link: prof ? prof.aba_pay_link : null
        };
      });
    }
  },

  async updateUser(userId, updates) {
    if (useFirebase) {
      await firestoreDb.collection('users').doc(userId).update(updates);
      const doc = await firestoreDb.collection('users').doc(userId).get();
      return { id: doc.id, ...doc.data() };
    } else {
      const index = localData.users.findIndex(u => u.id === userId);
      if (index >= 0) {
        localData.users[index] = { ...localData.users[index], ...updates };
        saveLocalDB();
        return localData.users[index];
      }
      return null;
    }
  },

  async updateUserRole(userId, role) {
    if (useFirebase) {
      await firestoreDb.collection('users').doc(userId).update({ role });
    } else {
      const user = localData.users.find(u => u.id === userId);
      if (user) user.role = role;
      saveLocalDB();
    }
  },

  async getSetting(key) {
    if (useFirebase) {
      const doc = await firestoreDb.collection('settings').doc(key).get();
      return doc.exists ? doc.data().value : null;
    } else {
      return localData.settings ? localData.settings[key] : null;
    }
  },

  async setSetting(key, value) {
    if (useFirebase) {
      await firestoreDb.collection('settings').doc(key).set({ value, updated_at: new Date().toISOString() });
    } else {
      localData.settings = localData.settings || {};
      localData.settings[key] = value;
      saveLocalDB();
    }
  },

  async savePlan(plan) {
    if (useFirebase) {
      await firestoreDb.collection('plans').doc(plan.id).set({
        ...plan,
        updated_at: new Date().toISOString()
      });
      return plan;
    } else {
      localData.plans = localData.plans || [];
      const index = localData.plans.findIndex(p => p.id === plan.id);
      if (index >= 0) {
        localData.plans[index] = { ...localData.plans[index], ...plan, updated_at: new Date().toISOString() };
      } else {
        localData.plans.push({
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          ...plan
        });
      }
      saveLocalDB();
      return plan;
    }
  },

  async getPlanById(id) {
    if (useFirebase) {
      const doc = await firestoreDb.collection('plans').doc(id).get();
      return doc.exists ? { id: doc.id, ...doc.data() } : null;
    } else {
      localData.plans = localData.plans || [];
      return localData.plans.find(p => p.id === id) || null;
    }
  },

  async getAllPlans() {
    if (useFirebase) {
      const snapshot = await firestoreDb.collection('plans').get();
      return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    } else {
      localData.plans = localData.plans || [];
      return localData.plans;
    }
  },

  async deletePlan(id) {
    if (useFirebase) {
      await firestoreDb.collection('plans').doc(id).delete();
      return true;
    } else {
      localData.plans = localData.plans || [];
      const index = localData.plans.findIndex(p => p.id === id);
      if (index >= 0) {
        localData.plans.splice(index, 1);
        saveLocalDB();
        return true;
      }
      return false;
    }
  }
};
