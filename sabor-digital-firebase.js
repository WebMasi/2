/* Sabor Digital · Firebase multi-tenant adapter (Firebase project MenúX) */
(function () {
  const firebaseConfig = {
    apiKey: "AIzaSyBWmLuxEnrVDIVhWx_D9JCgh0O06_vMxDc",
    authDomain: "menux-b9670.firebaseapp.com",
    projectId: "menux-b9670",
    messagingSenderId: "867703160532",
    appId: "1:867703160532:web:2927498e1ebebeaa4e0541",
    measurementId: "G-37SJXXH263"
  };
  // CONFIGURACIÓN CLOUDINARY: completa estos dos valores después de crear
  // un Upload Preset UNSIGNED desde el panel de Cloudinary.
  const cloudinaryConfig = {
    cloudName: "h9hq1ggq",
    uploadPreset: "MenuX_765"
  };
  const app = firebase.apps.find(a => a.name === "[DEFAULT]") || firebase.initializeApp(firebaseConfig);
  const auth = app.auth();
  const db = app.firestore();
  let tenantCache = null;
  const authReady = new Promise(resolve => { let unsub = () => {}; unsub = auth.onAuthStateChanged(user => { unsub(); resolve(user || null); }, () => resolve(null)); });
  auth.onAuthStateChanged(() => { tenantCache = null; });
  const urlStore = new URLSearchParams(location.search).get("store");
  const imageUrls = new Map();

  async function uploadToCloudinary(file, category = "products") {
    if (!file || !file.type || !file.type.startsWith("image/")) {
      throw new Error("Selecciona un archivo de imagen válido.");
    }
    if (cloudinaryConfig.cloudName === "TU_CLOUD_NAME" || cloudinaryConfig.uploadPreset === "TU_UPLOAD_PRESET_UNSIGNED") {
      throw new Error("Falta configurar Cloudinary. Completa cloudName y uploadPreset en sabor-digital-firebase.js.");
    }
    const identity = await currentIdentity();
    if (!identity) throw new Error("Inicia sesión para subir imágenes.");
    const dataUrl = await compressImage(file, 2 * 1024 * 1024);
    const blob = await (await fetch(dataUrl)).blob();
    const form = new FormData();
    form.append("file", blob, `${category}.webp`);
    form.append("upload_preset", cloudinaryConfig.uploadPreset);
    form.append("folder", `sabor-digital/${identity.ownerUid}/${category}`);
    const endpoint = `https://api.cloudinary.com/v1_1/${cloudinaryConfig.cloudName}/image/upload`;
    const response = await fetch(endpoint, { method: "POST", body: form });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.secure_url) {
      throw new Error(result?.error?.message || "Cloudinary no pudo guardar la imagen. Revisa el Upload Preset.");
    }
    return result.secure_url;
  }

  // Firestore admite documentos de hasta 1 MiB. Las imágenes se reducen
  // en el navegador para guardarlas como Data URL dentro del documento,
  // sin utilizar Firebase Storage ni requerir el plan Blaze.
  async function compressImage(file, maxBytes = 450 * 1024) {
    if (!file || !file.type || !file.type.startsWith("image/")) {
      throw new Error("Selecciona un archivo de imagen válido.");
    }
    const source = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("No se pudo leer la imagen."));
      reader.readAsDataURL(file);
    });
    const img = await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("No se pudo procesar la imagen."));
      image.src = source;
    });
    const maxSide = 1200;
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Tu navegador no pudo procesar la imagen.");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.86, 0.76, 0.66, 0.56, 0.46, 0.36]) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", quality));
      if (blob && blob.size <= maxBytes) {
        return await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error("No se pudo preparar la imagen."));
          reader.readAsDataURL(blob);
        });
      }
    }
    throw new Error("La imagen sigue siendo demasiado pesada. Prueba con una imagen más pequeña.");
  }

  function errResult(error) { return { data: null, error: { message: error?.message || String(error), code: error?.code || "firebase/error" } }; }
  async function currentIdentity() {
    await authReady;
    const user = auth.currentUser;
    if (!user) return null;
    if (tenantCache?.uid === user.uid) return tenantCache;

    // Una cuenta de personal solo es válida si conserva los dos vínculos
    // creados por el propietario: el registro global y el registro del negocio.
    const staffRef = db.collection("staffAccounts").doc(user.uid);
    const staffSnap = await staffRef.get();
    if (staffSnap.exists) {
      const staff = staffSnap.data() || {};
      const ownerUid = staff.ownerUid;
      if ((staff.accountType !== "staff" && staff.role !== "staff") || !ownerUid || staff.uid !== user.uid) {
        throw new Error("La cuenta de personal no tiene un vínculo válido con un negocio.");
      }
      const [ownerSnap, businessStaffSnap] = await Promise.all([
        db.collection("users").doc(ownerUid).get(),
        db.collection("businesses").doc(ownerUid).collection("staff").doc(user.uid).get()
      ]);
      const businessStaff = businessStaffSnap.exists ? businessStaffSnap.data() || {} : {};
      if (!ownerSnap.exists || !businessStaffSnap.exists || businessStaff.ownerUid !== ownerUid || businessStaff.uid !== user.uid || (businessStaff.accountType !== "staff" && businessStaff.role !== "staff")) {
        throw new Error("El acceso de esta cuenta al negocio fue retirado o no está completo.");
      }
      tenantCache = { id: user.uid, uid: user.uid, email: user.email || "", ownerUid, isStaff: true, accountType: "staff" };
      return tenantCache;
    }

    // Un usuario normal de MenúX solo se considera propietario si tiene
    // su documento de usuario/negocio. No se presume que todo Auth user sea dueño.
    const ownerSnap = await db.collection("users").doc(user.uid).get();
    if (!ownerSnap.exists) return null;
    tenantCache = { id: user.uid, uid: user.uid, email: user.email || "", ownerUid: user.uid, isStaff: false, accountType: "owner" };
    return tenantCache;
  }
  async function tenantUid() {
    const identity = await currentIdentity();
    if (!identity) throw new Error("Esta cuenta no tiene acceso a un panel de negocio.");
    if (urlStore && urlStore !== identity.ownerUid) {
      throw new Error("Esta cuenta no tiene acceso al negocio indicado en este enlace.");
    }
    return identity.ownerUid;
  }
  function publicStoreUid() {
    if (urlStore) return urlStore;
    throw new Error("Este enlace no contiene el identificador del negocio.");
  }
  function rowsCollection(ownerUid, table) {
    return db.collection("businesses").doc(ownerUid).collection("tables").doc(table).collection("rows");
  }
  function matches(row, filters) {
    return filters.every(f => {
      const a = row[f.key], b = f.value;
      if (f.op === "eq") return String(a) === String(b);
      if (f.op === "neq") return String(a) !== String(b);
      if (f.op === "gte") return a >= b;
      if (f.op === "lt") return a < b;
      if (f.op === "in") return f.value.map(String).includes(String(a));
      return true;
    });
  }
  class Query {
    constructor(table) { this.table = table; this.action = "select"; this.payload = null; this.filters = []; this.sorts = []; this.max = null; this.singleMode = ""; }
    select() { return this; }
    insert(payload) { this.action = "insert"; this.payload = payload; return this; }
    update(payload) { this.action = "update"; this.payload = payload; return this; }
    delete() { this.action = "delete"; return this; }
    eq(key, value) { this.filters.push({ key, op: "eq", value }); return this; }
    neq(key, value) { this.filters.push({ key, op: "neq", value }); return this; }
    gte(key, value) { this.filters.push({ key, op: "gte", value }); return this; }
    lt(key, value) { this.filters.push({ key, op: "lt", value }); return this; }
    in(key, value) { this.filters.push({ key, op: "in", value }); return this; }
    order(key, options = {}) { this.sorts.push([key, options.ascending !== false]); return this; }
    limit(n) { this.max = Number(n); return this; }
    single() { this.singleMode = "single"; return this; }
    maybeSingle() { this.singleMode = "maybe"; return this; }
    async execute() {
      try {
        // El catálogo público se puede consultar sin iniciar sesión y los
        // formularios públicos solo pueden crear solicitudes pendientes.
        const publicInsertTables = ["delivery_orders", "reservations", "orders", "alerts", "bill_requests"];
        const isPublicProductRead = this.action === "select" && this.table === "products";
        const isPublicRequestInsert = this.action === "insert" && publicInsertTables.includes(this.table);
        let ownerUid;
        if (isPublicProductRead || isPublicRequestInsert) {
          ownerUid = urlStore;
          if (!ownerUid) ownerUid = (await currentIdentity())?.ownerUid;
          if (!ownerUid) throw new Error("Este enlace no contiene el identificador del negocio.");
        } else {
          ownerUid = await tenantUid();
        }
        const ref = rowsCollection(ownerUid, this.table);
        let result = [];
        if (this.action === "insert") {
          const incoming = Array.isArray(this.payload) ? this.payload : [this.payload];
          const batch = db.batch();
          result = incoming.map((item, index) => {
            const row = { ...item };
            if (row.id == null) row.id = Date.now() + index;
            if (!row.created_at) row.created_at = new Date().toISOString();
            const docRef = ref.doc(String(row.id));
            batch.set(docRef, row);
            return row;
          });
          await batch.commit();
        } else {
          const snap = await ref.get();
          const all = snap.docs.map(d => ({ ...d.data(), __docId: d.id }));
          const found = all.filter(row => matches(row, this.filters));
          if (this.action === "update") {
            const batch = db.batch();
            found.forEach(row => batch.update(ref.doc(row.__docId), this.payload || {}));
            if (found.length) await batch.commit();
            result = found.map(row => ({ ...row, ...this.payload }));
          } else if (this.action === "delete") {
            const batch = db.batch();
            found.forEach(row => batch.delete(ref.doc(row.__docId)));
            if (found.length) await batch.commit();
            result = found;
          } else {
            result = found.map(({ __docId, ...row }) => row);
            for (const [key, asc] of this.sorts) result.sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * (asc ? 1 : -1));
            if (this.max != null) result = result.slice(0, this.max);
          }
        }
        if (this.singleMode === "single") return result.length ? { data: result[0], error: null } : { data: null, error: { message: "No se encontró el registro." } };
        if (this.singleMode === "maybe") return { data: result[0] || null, error: null };
        return { data: result, error: null };
      } catch (error) { return errResult(error); }
    }
    then(resolve, reject) { return this.execute().then(resolve, reject); }
  }
  const localDB = {
    from: table => new Query(table),
    auth: {
      async signInWithPassword({ email, password }) {
        try {
          const credential = await auth.signInWithEmailAndPassword(String(email).trim(), password);
          tenantCache = null;
          const identity = await currentIdentity();
          if (!identity) throw new Error("Esta cuenta es de MenúX, pero no está autorizada para entrar a un panel de negocio.");
          if (urlStore && identity.ownerUid !== urlStore) {
            await auth.signOut();
            tenantCache = null;
            throw new Error("Esta cuenta pertenece a otro negocio y no puede entrar desde este enlace.");
          }
          return { data: { user: identity }, error: null };
        } catch (error) { return errResult(error); }
      },
      async getUser() { try { return { data: { user: await currentIdentity() }, error: null }; } catch (error) { return errResult(error); } },
      async signOut() { try { await auth.signOut(); tenantCache = null; return { error: null }; } catch (error) { return errResult(error); } }
    },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    removeChannel: async channel => {
      if (channel && typeof channel.unsubscribe === "function") channel.unsubscribe();
    },
    storage: { from: bucket => ({
      async upload(path, file) {
        try {
          const ownerUid = await tenantUid();
          const safePath = `businesses/${ownerUid}/${bucket}/${path}`;
          const dataUrl = await compressImage(file);
          imageUrls.set(`${bucket}:${path}`, dataUrl);
          return { data: { path: safePath }, error: null };
        } catch (error) { return errResult(error); }
      },
      getPublicUrl(path) { return { data: { publicUrl: imageUrls.get(`${bucket}:${path}`) || path } }; }
    }) }
  };
  const api = {
    app, auth, db, localDB,
    async getIdentity() { return currentIdentity(); },
    async getTenantUid() { return tenantUid(); },
    async getBranding(ownerUid) {
      const uid = ownerUid || await tenantUid();
      const snap = await db.collection("businesses").doc(uid).collection("config").doc("branding").get();
      return snap.exists ? snap.data() : {};
    },
    async saveBranding(data) {
      const uid = await tenantUid();
      await db.collection("businesses").doc(uid).collection("config").doc("branding").set(data, { merge: true });
    },
    watchBranding(ownerUid, onChange, onError) {
      const uidPromise = ownerUid ? Promise.resolve(ownerUid) : tenantUid();
      let unsubscribe = null;
      let cancelled = false;
      uidPromise.then(uid => {
        if (cancelled) return;
        unsubscribe = db.collection("businesses").doc(uid).collection("config").doc("branding")
          .onSnapshot(snapshot => onChange(snapshot.exists ? snapshot.data() : {}),
            error => { if (typeof onError === "function") onError(error); });
      }).catch(error => { if (typeof onError === "function") onError(error); });
      return () => { cancelled = true; if (unsubscribe) unsubscribe(); };
    },
    // Escucha en tiempo real una tabla completa del negocio.
    // Devuelve una función para cancelar la suscripción cuando se cierre el panel.
    watchTable(table, onChange, onError, ownerUid) {
      let unsubscribe = null;
      let cancelled = false;
      const uidPromise = ownerUid ? tenantUid().then(uid => {
        if (uid !== ownerUid) throw new Error("No tienes acceso a los datos de este negocio.");
        return uid;
      }) : tenantUid();
      uidPromise.then(uid => {
        if (cancelled) return;
        unsubscribe = rowsCollection(uid, table).onSnapshot(snapshot => {
          const rows = snapshot.docs.map(doc => ({ ...doc.data() }));
          if (typeof onChange === "function") onChange(rows);
        }, error => {
          if (typeof onError === "function") onError(error);
          else console.error(`Error escuchando ${table} en tiempo real:`, error);
        });
      }).catch(error => {
        if (typeof onError === "function") onError(error);
        else console.error(`No se pudo iniciar la escucha de ${table}:`, error);
      });
      return () => {
        cancelled = true;
        if (unsubscribe) unsubscribe();
      };
    },
    async uploadBrandingLogo(file) {
      return await uploadToCloudinary(file, "branding");
    },
    async uploadImage(file, category = "products") {
      return await uploadToCloudinary(file, category);
    },
    async listStaff() {
      const uid = await tenantUid();
      const snap = await db.collection("businesses").doc(uid).collection("staff").get();
      return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    },
    async addStaff(email, password) {
      const identity = await currentIdentity();
      if (!identity || identity.accountType !== "owner" || identity.isStaff) throw new Error("Solo el propietario puede crear cuentas de personal.");
      if (password.length < 6) throw new Error("La contraseña debe tener al menos 6 caracteres.");
      const secondaryName = `staff-${Date.now()}`;
      const secondaryApp = firebase.initializeApp(firebaseConfig, secondaryName);
      try {
        const secondaryAuth = secondaryApp.auth();
        const credential = await secondaryAuth.createUserWithEmailAndPassword(email, password);
        const staffUid = credential.user.uid;
        const profile = { uid: staffUid, ownerUid: identity.uid, email: email.toLowerCase(), createdAt: new Date().toISOString(), role: "staff", accountType: "staff" };
        const batch = db.batch();
        batch.set(db.collection("staffAccounts").doc(staffUid), profile);
        batch.set(db.collection("businesses").doc(identity.uid).collection("staff").doc(staffUid), profile);
        await batch.commit();
        await secondaryAuth.signOut();
        return profile;
      } finally { await secondaryApp.delete(); }
    },
    async removeStaff(staffUid) {
      const identity = await currentIdentity();
      if (!identity || identity.accountType !== "owner" || identity.isStaff) throw new Error("Solo el propietario puede quitar cuentas de personal.");
      const uid = identity.ownerUid;
      const profileRef = db.collection("staffAccounts").doc(staffUid);
      const profileSnap = await profileRef.get();
      if (!profileSnap.exists || profileSnap.data().ownerUid !== uid) throw new Error("Esta cuenta no pertenece a tu negocio.");
      const batch = db.batch();
      batch.delete(profileRef);
      batch.delete(db.collection("businesses").doc(uid).collection("staff").doc(staffUid));
      await batch.commit();
      tenantCache = null;
    }
  };
  window.SaborDigitalFirebase = api;
  window.localDB = localDB;
  window.SaborDigitalReady = Promise.resolve(api);
})();
