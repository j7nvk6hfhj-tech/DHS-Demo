// DHS Logistics - Orders Dashboard (Alpha): GitHub Pages + Firebase version (v2: low-read data loading)
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, sendEmailVerification, sendPasswordResetEmail, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager, doc as fsDoc, collection as fsCollection,
  getDoc, getDocFromServer, getDocs, setDoc as fsSetDoc, updateDoc as fsUpdateDoc, deleteDoc as fsDeleteDoc, onSnapshot, query, where,
  writeBatch as fsWriteBatch, increment } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

/* ---------- Enter demo (28 Dec 2026): the Admin sees the dashboard exactly as one of the team sees it.
   While the demo is on, nothing is kept anywhere: every database save is turned away here, before it leaves the page,
   with "Demo: nothing is saved."; nothing is written to the device either (no downloads, and the screen, language and theme
   choices made in the demo are not remembered). Exit demo reloads the page, so the Admin comes back exactly as before. ---------- */
const DEMO = { on: false, me: "", who: "", role: "" };
const demoNo = () => Promise.reject(Object.assign(new Error("Demo: nothing is saved."), { code: "demo" }));
const setDoc = (...a) => DEMO.on ? demoNo() : fsSetDoc(...a);
const updateDoc = (...a) => DEMO.on ? demoNo() : fsUpdateDoc(...a);
const deleteDoc = (...a) => DEMO.on ? demoNo() : fsDeleteDoc(...a);
// a batch is checked when it is sent, so one started just before the demo can't be sent during it either
const writeBatch = db => { const real = fsWriteBatch(db), b = { set: (...a) => (real.set(...a), b), update: (...a) => (real.update(...a), b),
  delete: (...a) => (real.delete(...a), b), commit: () => DEMO.on ? demoNo() : real.commit() }; return b; };

/* =====================================================================
   HOW DATA IS LOADED (keeps Firebase reads low)
   - Live: orders that are still pending (any date) + every order of today
     and of the days that still have pending orders (needed for tokens).
   - All Orders: older dates load only when someone picks dates and taps Load.
   - Summary: one small "daysum" record per day holds that day's totals, so a
     month's summary reads about 31 records. Kept up to date on every change.
   ===================================================================== */
const MAX_LIVE_DAYS = 30;          // Firestore "in" queries allow up to 30 values
const STARTER_DEALERS = ["Dhaam Home Solutions", "CL Traders", "Shree Sai Associate"];
const PRODUCTS = ["PPC","PPC Black","OPC 43","OPC 53","Super Strong (SS)","Weather Protect (WSP)"];
// Dispatch depots. Optional when the order is taken; needed to mark it dispatched (the database rules hold the same list).
// Rishikesh and Vikasnagar added 3 Dec 2026.
const DEPOTS = ["Transport Nagar", "Harrawala", "Doiwala", "Rishikesh", "Vikasnagar"];
// Dispatch areas (3 Dec 2026). Every order is entered for one area (compulsory, Admins included). Each person sees only the
// orders of the areas ticked for them under Settings → Team; the Admin sees everything. The exact depot is still picked at
// dispatch, from the order's area (or JK Factory). Older orders take their area from their depot; an order with neither
// shows only to the Admin (and to anyone whose areas aren't set yet) under "Pick an area".
const AREAS = ["TP/Harrawala", "Rishikesh", "Doiwala", "Vikasnagar"];
const AREA_DEPOTS = { "TP/Harrawala": ["Transport Nagar", "Harrawala"], "Rishikesh": ["Rishikesh"], "Doiwala": ["Doiwala"], "Vikasnagar": ["Vikasnagar"] };
const depotArea = d => AREAS.find(a => AREA_DEPOTS[a].includes(d)) || "";
const areaOf = o => !o ? "" : AREAS.includes(o.area) ? o.area : depotArea(o.depot);
// Factory direct (2 Dec 2026): the dispatch team can send an order straight from the JK factory instead of a depot. Picked
// like a depot ("JK Factory"). It leaves the depot queue for its own list under Queue, takes nothing from depot stock, and
// is marked dispatched once the material has reached the site. Its time counts in the average time taken, but not in the
// dispatch time estimate or the "waiting too long" alert (the factory sets that pace, not the yard).
const FACTORY = "JK Factory";
const DISP_FROM = DEPOTS.concat(FACTORY);
const isFac = o => !!o && o.depot === FACTORY;
const depotsFor = (area, val) => { const l = area && AREA_DEPOTS[area] ? AREA_DEPOTS[area].concat(FACTORY) : DISP_FROM.slice(); if (val && DISP_FROM.includes(val) && !l.includes(val)) l.unshift(val); return l; };
const areaSelect = (id, val, ph) => `<select id="${id}" required><option value="">${ph || "Select area"}</option>${AREAS.map(a => `<option${a === val ? " selected" : ""}>${a}</option>`).join("")}</select>`;
const depotSelect = (id, val, area) => `<select id="${id}"><option value="">Select depot</option>${depotsFor(area, val).map(d => `<option${d === val ? " selected" : ""}${d === FACTORY ? ' value="' + FACTORY + '"' : ""}>${d === FACTORY ? "JK Factory (direct)" : d}</option>`).join("")}</select>`;

let fbApp, auth, fdb;   // Firebase connection, set up further down
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const pad = n => String(n).padStart(2, "0");
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const dayKey = ms => { const d = new Date(ms); return d.getFullYear() + "-" + pad(d.getMonth()+1) + "-" + pad(d.getDate()); };
const fmtDay = k => { const [y,m,d] = k.split("-"); return +d + " " + MON[+m-1]; };
const fmtDT = ms => { if (ms == null) return ""; const d = new Date(ms); return d.getDate() + " " + MON[d.getMonth()] + ", " + pad(d.getHours()) + ":" + pad(d.getMinutes()); };
const fmtTime = ms => { const d = new Date(ms); return pad(d.getHours()) + ":" + pad(d.getMinutes()); };
const toLocalInput = ms => { const d = new Date(ms); return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate())+"T"+pad(d.getHours())+":"+pad(d.getMinutes()); };
const fromLocalInput = v => v ? new Date(v).getTime() : NaN;
const hm = ms => { if (ms == null || isNaN(ms)) return ""; const m = Math.max(0, Math.round(ms/60000)); return Math.floor(m/60) + ":" + pad(m%60); };
const waitTxt = ms => { const m = Math.max(0, Math.round(ms/60000)); const d = Math.floor(m/1440), h = Math.floor((m%1440)/60), mm = m%60; return (d? d+"d ":"") + (d||h ? h+"h ":"") + mm + "m"; };
const tonnes = bags => (bags * 50 / 1000).toLocaleString("en-IN", {maximumFractionDigits:1});
const inr = n => Number(n || 0).toLocaleString("en-IN");

const S = {
  me:null, myName:"", role:null, isAdmin:false, canEdit:false, canWrite:false,
  members:[], vehicles:[], dealers:[], dealerList:[], dealerInfo:{}, view:"new", confirmId:null, lastId:null,
  today: dayKey(Date.now()),
  pending: [],                  // raw orders with open == true (live)
  live: new Map(),              // raw orders of the live days (live)
  liveDays: new Set(),          // days fully covered by the live listener
  liveKey: "",
  range: { from:null, to:null, map:new Map(), at:null },   // on-demand older orders
  sums: new Map(), sumAt: {},   // daysum records by day; when each month was fetched
  report: null,                 // weekly email settings (Admin only)
  lang: (() => { try { return localStorage.getItem("dhs.lang") === "hi" ? "hi" : "en"; } catch(e){ return "en"; } })(),
  all: []
};

/* ---------- Hindi ----------
   These labels switch here. Everything else on the screen (buttons, hints, messages, dates, the stock ledger) is
   switched by hindi.js as it appears; the Brief stays in English. Names people typed and product names stay as
   they are. The choice is kept on each device only: no database reads or writes. */
const HI = {
  // dispatch areas (3 Dec 2026)
  "Dispatch area": "डिस्पैच क्षेत्र", "Dispatch areas": "डिस्पैच क्षेत्र", "Pick an area": "क्षेत्र चुनें", "No area yet": "अभी कोई क्षेत्र नहीं",
  "All areas": "सभी क्षेत्र", "Not set yet: sees every area": "अभी तय नहीं: सभी क्षेत्र दिखते हैं", "No area: sees no orders": "कोई क्षेत्र नहीं: कोई ऑर्डर नहीं दिखता",
  "Queue is clear": "कतार खाली है",
  "Enter demo": "डेमो खोलें", "Exit demo": "डेमो बंद करें", "Demo": "डेमो", "Nothing is saved": "कुछ सेव नहीं होता",
  "Seeing the dashboard as": "डैशबोर्ड किसकी नज़र से", "No one yet": "अभी कोई नहीं", "Every area": "सभी एरिया", "Going back…": "वापस जा रहे हैं…",
  "See the dashboard exactly as each person sees it: their tabs, buttons and areas, with today's real orders. Nothing you do in the demo is saved.": "हर व्यक्ति को डैशबोर्ड जैसा दिखता है, ठीक वैसा देखें: उनके टैब, बटन और एरिया, आज के असली ऑर्डर के साथ। डेमो में आप जो भी करें, कुछ सेव नहीं होता।",
  "See it as someone new would, with every area": "नए व्यक्ति की नज़र से देखें, सभी एरिया के साथ",
  "Demo: nothing is saved.": "डेमो: कुछ सेव नहीं हुआ।",
  "This is a demo. Tap Exit demo at the top to leave it.": "यह डेमो है। बाहर निकलने के लिए ऊपर 'डेमो बंद करें' दबाएँ।",
  "WhatsApp doesn't open in the demo.": "डेमो में व्हाट्सऐप नहीं खुलता।", "Downloads are off in the demo.": "डेमो में डाउनलोड बंद है।",
  "The stock book isn't part of the demo": "स्टॉक बुक डेमो में नहीं है",
  "It has its own sign-in, so in the demo it would open as yours, with every right. Exit the demo to open it.": "इसका अपना साइन-इन है, इसलिए डेमो में यह आपके नाम से, सारे अधिकारों के साथ खुलती। इसे खोलने के लिए डेमो बंद करें।",
  "can see it and make changes.": "इसे देख सकते हैं और बदलाव कर सकते हैं।", "can see it, but can't change anything.": "इसे देख सकते हैं, पर कुछ बदल नहीं सकते।", "Display": "डिस्प्ले", "Dark": "डार्क", "Light": "लाइट", "Light mode on": "लाइट मोड चालू", "How the dashboard looks on this device. Each phone or computer keeps its own choice.": "इस डिवाइस पर डैशबोर्ड कैसा दिखे। हर फ़ोन या कंप्यूटर अपनी पसंद अलग रखता है।", "Dark mode on": "डार्क मोड चालू",
  "Default. Easier on the eyes, and in the evening.": "डिफ़ॉल्ट। आँखों के लिए आरामदायक, शाम को भी।", "Brighter; easier to read in strong daylight.": "ज़्यादा रोशन; तेज़ धूप में पढ़ना आसान।", "Party phone book": "पार्टी फ़ोन बुक", "Fill from past orders": "पुराने ऑर्डर से भरें",
  "When a dealer's party orders again, the order form fills in their phone and delivery location from their last order. New orders keep it up to date by themselves; fill it once from past orders so repeat parties are known from day one.": "जब किसी डीलर की पार्टी दोबारा ऑर्डर करती है, तो ऑर्डर फ़ॉर्म उसके पिछले ऑर्डर से फ़ोन और डिलीवरी की जगह भर देता है। नए ऑर्डर इसे अपने-आप अपडेट रखते हैं; पुराने ऑर्डर से एक बार भर दें ताकि दोबारा आने वाली पार्टियाँ पहले दिन से पहचानी जाएँ।",
  "Filled from the order of": "इस ऑर्डर से भरा गया:", "Change it if it's different.": "अलग हो तो बदल दें।", "Other numbers used for this name:": "इस नाम के दूसरे नंबर:", "Nothing on hold": "कुछ भी होल्ड पर नहीं", "No advance orders": "कोई एडवांस ऑर्डर नहीं", "on hold": "होल्ड पर", "scheduled": "शेड्यूल",
  "These open orders have no dispatch area yet, so only you can see them. Pick one and the order goes to that area's people.": "इन खुले ऑर्डर का अभी कोई डिस्पैच क्षेत्र नहीं है, इसलिए ये सिर्फ़ आपको दिखते हैं। क्षेत्र चुनें, ऑर्डर उस क्षेत्र के लोगों के पास चला जाएगा।",
  "Each person sees and handles only the orders of the areas ticked for them. The Admin sees every area. Anyone can enter an order for any area; it then shows to that area's people.": "हर व्यक्ति को सिर्फ़ उसके टिक किए क्षेत्रों के ऑर्डर दिखते हैं। एडमिन को सब दिखता है। कोई भी किसी भी क्षेत्र का ऑर्डर डाल सकता है; वह उस क्षेत्र के लोगों को दिखता है।",
  "New Order": "नया ऑर्डर", "Orders": "ऑर्डर", "Summary": "सारांश", "Stock": "स्टॉक", "Settings": "सेटिंग्स",
  "Queue": "कतार", "All orders": "सभी ऑर्डर", "Dealers": "डीलर", "Vehicles": "गाड़ियाँ", "Team & emails": "टीम और ईमेल",
  "Help": "मदद", "Sign out": "साइन आउट",
  // headings
  "New order": "नया ऑर्डर", "Today": "आज", "Dispatch queue": "डिस्पैच कतार", "Dealer-wise": "डीलर के अनुसार", "Day-wise": "दिन के अनुसार",
  "Authorised dealers": "अधिकृत डीलर", "Edit dealer": "डीलर बदलें", "Staff permissions": "स्टाफ़ की अनुमतियाँ", "Under maintenance": "रखरखाव चल रहा है", "Check again": "फिर देखें", "Maintenance": "रखरखाव", "Maintenance is on.": "रखरखाव चालू है।", "Turn off": "बंद करें", "Pause the dashboard for staff": "स्टाफ़ के लिए डैशबोर्ड रोकें", "Message to staff (optional)": "स्टाफ़ के लिए संदेश (वैकल्पिक)", "Vehicles & GPS tracking": "गाड़ियाँ और GPS ट्रैकिंग", "How to get a tracking link": "ट्रैकिंग लिंक कैसे लें",
  "Team & roles": "टीम और रोल", "Who can do what": "कौन क्या कर सकता है", "Report emails": "रिपोर्ट ईमेल",
  "Weekly report": "साप्ताहिक रिपोर्ट", "Daily contact list": "दैनिक संपर्क सूची", "Monthly master file": "मासिक मास्टर फ़ाइल", "Edit order": "ऑर्डर बदलें", "Download Excel": "Excel डाउनलोड",
  // field labels
  "Order date & time": "ऑर्डर की तारीख और समय", "Dealer": "डीलर", "Party / customer": "पार्टी / ग्राहक", "Phone": "फ़ोन",
  "Delivery location": "डिलीवरी की जगह", "Products & bags (50 kg)": "प्रोडक्ट और बैग (50 किलो)", "Vehicle no.": "गाड़ी नंबर",
  "Driver": "ड्राइवर", "Remarks": "टिप्पणी", "Mark as": "स्थिति", "Dispatched at": "डिस्पैच का समय", "From": "से", "To": "तक",
  "Status": "स्थिति", "Search": "खोजें", "Search party, location or phone": "पार्टी, जगह या फ़ोन खोजें", "Month": "महीना", "Dealer name": "डीलर का नाम",
  "Contact person": "संपर्क व्यक्ति", "Area": "क्षेत्र", "WheelsEye tracking link": "WheelsEye ट्रैकिंग लिंक",
  "Name": "नाम", "Email": "ईमेल", "Password": "पासवर्ड", "Role": "रोल", "Day": "दिन", "Day of the month": "महीने की तारीख", "Time (India)": "समय (भारत)",
  // column names
  "Token": "टोकन", "Order of the day": "दिन का ऑर्डर", "On hold": "होल्ड पर", "on hold": "होल्ड पर", "out of queue": "लाइन से बाहर", "Put on hold": "होल्ड पर रखें", "Reason (optional)": "कारण (वैकल्पिक)",
  "Cancel this order?": "यह ऑर्डर रद्द करें?", "Scheduled": "आगे के ऑर्डर", "coming days": "आने वाले दिन", "Deliver on": "डिलीवरी की तारीख़", "Change date": "तारीख़ बदलें", "Expected": "अनुमान", "these dates": "इन तारीख़ों में", "Vehicle number needed": "गाड़ी नंबर ज़रूरी है", "Dispatch depot needed": "डिस्पैच डिपो ज़रूरी है", "Driver's phone": "ड्राइवर का फ़ोन", "Depot-wise": "डिपो-वार", "Depot": "डिपो", "Phone number needed": "फ़ोन नंबर ज़रूरी है", "Details needed before dispatch": "डिस्पैच से पहले जानकारी ज़रूरी है", "Vehicle number and depot needed": "गाड़ी नंबर और डिपो ज़रूरी है", "Dispatch depot": "डिस्पैच डिपो",  "In line": "लाइन में", "for dispatch": "डिस्पैच के लिए", "Order time": "ऑर्डर का समय", "Party": "पार्टी", "Location": "जगह", "Products": "प्रोडक्ट", "Total bags": "कुल बैग",
  "Vehicle": "गाड़ी", "Time taken": "लगा समय", "Entered by": "दर्ज किया", "Device": "डिवाइस", "Pending": "बाकी", "Factory": "फ़ैक्ट्री", "Send from factory": "फ़ैक्ट्री से भेजें", "Back to depot queue": "डिपो कतार में वापस", "Direct from factory": "सीधे फ़ैक्ट्री से", "Reached at": "पहुँचा", "Not in the depot line and not taken from depot stock. Mark dispatched when the material reaches the site.": "डिपो की कतार में नहीं, डिपो स्टॉक से नहीं कटता। माल साइट पर पहुँचने पर डिस्पैच दर्ज करें।", "Dispatched": "डिस्पैच हुए",
  "Cancelled": "रद्द", "Bags": "बैग", "ordered": "ऑर्डर हुए", "dispatched": "डिस्पैच हुए", "Pending bags": "बाकी बैग", "Avg time": "औसत समय", "Last order": "आखिरी ऑर्डर", "Date": "तारीख",
  "Link status": "लिंक की स्थिति", "Link valid until": "लिंक कब तक चलेगा", "Link added": "लिंक जोड़ा", "Email (login ID)": "ईमेल (लॉगिन ID)",
  // small labels on cards
  "in line": "लाइन में", "bags": "बैग", "Ordered": "ऑर्डर", "Waiting": "इंतज़ार", "Pending now": "अभी बाकी", "this month": "इस महीने",
  "all dates": "सभी तारीखें", "cancelled": "रद्द", "Avg time taken": "औसत लगा समय", "order → dispatch": "ऑर्डर → डिस्पैच"
};
// "Entered by Ramesh" on queue cards (Hindi word order: "Ramesh ने दर्ज किया")
const enteredBy = o => !o.createdBy ? "" : S.lang === "hi"
  ? `<span class="by"><b>${esc(nameOf(o.createdBy))}</b> <span lang="hi">ने दर्ज किया</span></span>`
  : `<span class="by">Entered by <b>${esc(nameOf(o.createdBy))}</b></span>`;

// Who changed an order last, and when (saved with every change)
const stamp = () => ({ updatedBy: S.me || null, updatedAt: Date.now() });

/* ---------- WhatsApp messages to the customer: opens WhatsApp with the text ready; staff tap Send. No server involved. */
function waNumber(p){ let d = (p || "").replace(/\D/g, ""); if (d.length === 11 && d[0] === "0") d = d.slice(1); if (d.length === 10) d = "91" + d; return d.length >= 11 && d.length <= 13 ? d : ""; }
function waText(o){
  if (o.status === "Dispatched")
    { const self = isSelf(o.vehicle), v = self ? {} : vehicleOf(o.vehicle) || {}, dn = self ? "" : o.driver || v.driver || "", dph = self ? "" : o.driverPhone || v.driverPhone || "";
      return `DHS Logistics: your order of ${fmtDay(o.day)} was dispatched at ${fmtDT(o.executedAt)}.${!o.vehicle ? "" : self ? " Vehicle: Self (your own vehicle)." : " Vehicle: " + o.vehicle + "."}${dn || dph ? " Driver: " + [dn, dph].filter(Boolean).join(", ") + "." : ""} ${o.bags} bags: ${fmtItems(o)}.`; }
  const inLine = o.queue ? ` It is ${ordinal(o.queue)} in line for dispatch.` : "";
  return `DHS Logistics: we have received your order${o.status === "Scheduled" ? " for " + fmtDay(o.day) : ""}.${inLine} ${o.bags} bags: ${fmtItems(o)}.${o.dealer ? " Dealer: " + o.dealer + "." : ""} We will message you when it is dispatched.`;
}
const WA_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.5 8.5 0 0 1-12.6 7.4L3 20.5l1.6-5.2A8.5 8.5 0 1 1 21 11.5z"/></svg>';
const waBtn = (o, label) => S.canWrite && o && o.status !== "Cancelled"
  ? `<a class="btn sm wa" href="${esc(`https://wa.me/${waNumber(o.phone)}?text=${encodeURIComponent(waText(o))}`)}" target="_blank" rel="noopener">${WA_ICON}${label}</a>` : "";

// T(): label as HTML (marked as Hindi so phones use a Hindi font); t(): plain text
const T = s => S.lang === "hi" && HI[s] ? `<span lang="hi">${HI[s]}</span>` : esc(s);
const t = s => S.lang === "hi" && HI[s] ? HI[s] : s;

function toast(msg){ const t=$("toast"); t.textContent=msg; t.hidden=false; clearTimeout(toast.t); toast.t=setTimeout(()=>t.hidden=true, 3200); }
function failMsg(e){
  if (e && e.code === "demo") return "Demo: nothing is saved.";
  if (e && e.code === "permission-denied") return "The database refused this change. Reload the page and try again; if it happens again, tell your Admin.";
  if (e && e.code === "resource-exhausted") return "Daily free limit reached. Ask the Admin to check the Firebase plan.";
  return "Couldn't save. Check your connection and try again.";
}
const ROLES = ["admin","dispatch","dmo","desk","viewer"];
// Designations. The stored keys stay the same as before; only the names changed:
// "dispatch" = Supervisor (was Dispatch), "desk" = Dispatch (was Order desk).
// "dmo" = DMO (5 Nov 2026): every right a Supervisor has, including the Supervisor permission switches.
const ROLE_LABEL = { admin:"Admin", dispatch:"Supervisor", dmo:"DMO", desk:"Dispatch", viewer:"Viewer" };
function nameOf(email){ if (!email) return ""; const m = S.members.find(x => x.id === email); return (m && m.name) || email; }
// The areas this person looks after (ticked by the Admin under Settings → Team). The Admin: every area. Not set yet: every
// area, as before (S.meAreas null), until the Admin ticks them.
const myAreas = () => S.isAdmin || !Array.isArray(S.meAreas) ? AREAS.slice() : S.meAreas.filter(a => AREAS.includes(a));
const scoped = () => !S.isAdmin && Array.isArray(S.meAreas);
// Which orders this person sees: those of their areas. An order with no area: only the Admin and anyone not set up yet.
const sees = o => { const a = areaOf(o); return a ? myAreas().includes(a) : !scoped(); };
function banner(text){ const b = $("banner"); if (!text){ b.hidden = true; return; } b.hidden = false; b.textContent = text; }

/* ---------- orders: status, tokens, queue ---------- */
// Advance orders: schedAt = midnight of the day the order is meant to go. Until 6 am that day it is "Scheduled" (not in the
// queue); at 6 am, when work starts, it joins the line. Time taken and the queue count from 6 am, not from midnight or the
// booking (never later than its dispatch). Worked out here, not stored, so "Recalculate month" applies it to past orders too.
const SCHED_START = 6 * 3600e3;
const schedStart = o => o.schedAt + SCHED_START;
const qAt = o => {
  if (o.schedAt == null) return o.orderAt;
  const q = Math.max(o.orderAt, schedStart(o));
  return o.dispatchedAt != null ? Math.min(q, Math.max(o.orderAt, o.dispatchedAt)) : q;
};
function norm(o){
  const at = o.dispatchedAt ?? null, q = qAt(o);
  const status = at != null ? "Dispatched" : o.mark === "Cancelled" ? "Cancelled" : o.hold === true ? "On hold"
    : o.schedAt != null && S.today && (dayKey(o.schedAt) > S.today || Date.now() < schedStart(o)) ? "Scheduled" : "Pending";
  return { ...o, day: o.day || dayKey(o.orderAt), status, qAt: q, executedAt: at, taken: at != null ? workMs(q, at) : null };   // working hours only
}
const byTime = (a,b) => (qAt(a) - qAt(b)) || ((a.createdAt||0) - (b.createdAt||0)) || (a.id < b.id ? -1 : 1);
function known(){
  // complete days = live days + loaded range days; tokens are only given where the whole day is known
  const m = new Map();
  for (const [id, o] of S.range.map) if (!S.live.has(id) && !S.liveDays.has(o.day || dayKey(o.orderAt))) m.set(id, o);
  for (const [id, o] of S.live) m.set(id, o);
  const complete = [...m.values()].map(norm).sort(byTime);
  const per = {}; for (const o of complete){ per[o.day] = (per[o.day]||0) + 1; o.token = per[o.day]; }
  const ids = new Set(complete.map(o => o.id));
  const extra = S.pending.filter(o => !ids.has(o.id)).map(o => ({ ...norm(o), token:null }));
  const all = complete.concat(extra).sort(byTime);
  // each area is its own line (3 Dec 2026); factory orders aren't in a depot line
  const qn = {}; for (const o of all) { const a = areaOf(o); o.queue = o.status === "Pending" && !isFac(o) ? (qn[a] = (qn[a] || 0) + 1) : null; }
  return all;
}

/* ---------- day totals (daysum) ---------- */
function aggOf(list){
  const a = emptyAgg();
  for (const o of list){ const st = o.status === "On hold" ? "Hold" : o.status === "Scheduled" ? "Pending" : o.status, b = +o.bags || 0;
    a.n++; a[st]++; if (st === "Cancelled") a.cbags += b; else a.bags += b;
    if (st === "Pending") a.pbags += b; if (st === "Hold") a.hbags += b;
    if (o.taken != null && !isSelf(o.vehicle)){ a.tsum += o.taken; a.tn++; }   // Self dispatches aren't counted in average time
    if (a.last == null || o.orderAt > a.last) a.last = o.orderAt; }
  return a;
}
function partOf(list){
  const groups = {}; for (const o of list) (groups[o.dealer || ""] ||= []).push(o);
  const dg = {}; for (const o of list) (dg[o.depot || ""] ||= []).push(o);
  return { total: aggOf(list), dealers: Object.entries(groups).map(([dealer, l]) => ({ dealer, ...aggOf(l) })),
    depots: Object.entries(dg).map(([depot, l]) => ({ depot, ...aggOf(l) })) };
}
function daySummary(day, list){
  const ag = {}; for (const o of list) (ag[areaOf(o)] ||= []).push(o);
  return { day, ...partOf(list),
    // the same totals for each area (3 Dec 2026), so each person's Summary shows only their areas
    areas: Object.entries(ag).map(([area, l]) => ({ area, ...partOf(l) })),
    // [order time, dispatch time, cancelled (time, or -1 if not known)] for each order: used by the dispatch estimate
    // (Self orders are left out: they go when the customer's own vehicle arrives, which says nothing about the yard's pace)
    // 15 Nov fix: the database can't store a list inside a list, so each order is a small record {q, d, c}. Before this,
    // every day's totals were refused (silently), so past days were missing from Summary and the estimate learned nothing.
    flow: list.filter(o => !isSelf(o.vehicle) && !isFac(o)).map(o => ({ q: o.qAt ?? qAt(o), d: o.executedAt ?? null, c: o.status === "Cancelled" ? (o.cancelledAt || -1) : null, a: areaOf(o) })), updatedAt: Date.now() };
}
function addAgg(t, a){ for (const k of ["n","Pending","Hold","Dispatched","Cancelled","bags","pbags","hbags","cbags","tsum","tn"]) t[k] += a[k] || 0; if (a.last != null && (t.last == null || a.last > t.last)) t.last = a.last; return t; }
const emptyAgg = () => ({ n:0, Pending:0, Hold:0, Dispatched:0, Cancelled:0, bags:0, pbags:0, hbags:0, cbags:0, tsum:0, tn:0, last:null });

/* ---------- Dispatch time estimate ----------
   The queue is first come, first served, so an order that is k-th in line goes after k more dispatches.
   From ALL past dispatches the dashboard learns (how much more recent weeks count is chosen by the check below): the yard's pace (time between back-to-back dispatches while orders were waiting), the usual first and last
   dispatch times, and weekdays with no dispatching (judged on the last 8 weeks).
   Estimate = now + k x pace, counted only within working hours.
   It also checks itself on the last 60 days of orders: what it would have estimated vs. when each order really went,
   for four weightings of recent vs. older days (keeps the closest), and for "order time + average wait"; it uses whichever was closer.
   Reads: one small daily-total record per day of the last 6 months, once a day per device (kept on the device for the day),
   so the reads stop growing after 6 months; recent weeks count most anyway. */
const ETA_MIN_DAYS = 5, ETA_CLOSED_DAYS = 56, ETA_CHECK_DAYS = 60, ETA_HISTORY_DAYS = 183;
const midnight = ms => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const nextMidnight = ms => midnight(midnight(ms) + 36 * 3600e3);
// Working hours, for "time taken": Monday to Saturday 6 am to 6 pm, Sunday 6 am to 4 pm. Time outside them isn't counted,
// so an order taken at night, or left over from the evening, counts from 6 am. (Same rule in report_emails.py.)
const WORK_START = 6 * 3600e3, workEnd = wd => (wd === 0 ? 16 : 18) * 3600e3;   // wd: 0 = Sunday
function workMs(a, b){
  if (a == null || b == null || !(b > a)) return 0;
  let t = 0, d0 = midnight(a);
  for (let i = 0; i < 400 && d0 < b; i++, d0 = nextMidnight(d0))
    t += Math.max(0, Math.min(b, d0 + workEnd(new Date(d0).getDay())) - Math.max(a, d0 + WORK_START));
  return t;
}
const median =a => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
// weighted quantile: values with weights (recent days weigh more)
function wq(vals, ws, q){
  if (!vals.length) return null;
  const idx = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]), tot = ws.reduce((t, w) => t + w, 0);
  let acc = 0; for (const i of idx){ acc += ws[i]; if (acc >= tot * q) return vals[i]; }
  return vals[idx[idx.length - 1]];
}
function etaAt(md, from, k, per){
  if (!md || !md.ready || !k || from == null) return null;
  per = per || md.m; let left = k * per, cur = from;
  for (let guard = 0; guard < 40; guard++){
    const d0 = midnight(cur), ws = d0 + md.start - per, we = d0 + md.end;   // work starts about one gap before the usual first dispatch
    if (md.closed[new Date(cur).getDay()] || cur >= we) { cur = nextMidnight(cur); continue; }
    if (cur < ws) cur = ws;
    if (cur + left <= we) return cur + left;
    left -= we - cur; cur = nextMidnight(cur);
  }
  return null;
}
// Fit the yard's pattern from per-day dispatch lists; hl = half-life in days (0 = every day counts the same).
function etaFit(days, todayMs, firstDay, byDay, hl){
  const ws = days.map(d => hl ? Math.pow(0.5, (todayMs - d.at) / 864e5 / hl) : 1);
  const recentFrom = dayKey(todayMs - ETA_CLOSED_DAYS * 864e5), seen = Array(7).fill(0), worked = Array(7).fill(0);
  for (const k of daysBetween(firstDay > recentFrom ? firstDay : recentFrom, dayKey(todayMs - 864e5))) { const w = new Date(k + "T12:00:00").getDay(); seen[w]++; if ((byDay.get(k) || []).length) worked[w]++; }
  return { v: 3, ready: true, days: days.length, from: firstDay, hl,
    m: wq(days.map(d => d.gap), ws, 0.5), lo: wq(days.map(d => d.gap), ws, 0.25), hi: wq(days.map(d => d.gap), ws, 0.75),
    start: wq(days.map(d => d.first), ws, 0.5), end: wq(days.map(d => d.last), ws, 0.5),
    // weekdays with no dispatching, judged on the last 8 weeks (so a change in the weekly off-day is picked up)
    closed: seen.map((n, w) => n >= 2 && worked[w] === 0) };
}
function etaModel(flows, todayKey){
  const todayMs = Date.parse(todayKey + "T12:00:00"), byDay = new Map();
  for (const f of flows) if (f[1] != null) { const k = dayKey(f[1]); if (k < todayKey) (byDay.get(k) || byDay.set(k, []).get(k)).push(f); }
  const days = [];
  for (const [k, l] of byDay){
    if (l.length < 3) continue; l.sort((a, b) => a[1] - b[1]);
    const f = l[0][1] - midnight(l[0][1]), z = l[l.length - 1][1] - midnight(l[0][1]);
    if (z - f < 3600e3) continue;
    // the yard's pace: gaps between two dispatches when the next order was already waiting (idle time doesn't count)
    const busy = []; for (let i = 1; i < l.length; i++) if (l[i][0] <= l[i - 1][1]) busy.push(l[i][1] - l[i - 1][1]);
    days.push({ at: Date.parse(k + "T12:00:00"), first: f, last: z, gap: busy.length >= 3 ? median(busy) : (z - f) / (l.length - 1) });
  }
  const firstDay = [...byDay.keys()].sort()[0] || todayKey;
  if (days.length < ETA_MIN_DAYS) return { v: 3, ready: false, days: days.length, from: firstDay };
  // The check: orders from the last 60 days. Place in line = orders still waiting when it came in (10-day look-back).
  const os = flows.filter(f => f[0] != null && f[2] !== -1).sort((a, b) => a[0] - b[0]);
  const checkFrom = Math.max(todayMs - ETA_CHECK_DAYS * 864e5, Date.parse(firstDay + "T00:00:00") + 3 * 864e5);
  const tests = []; let lo = 0;
  for (let i = 0; i < os.length; i++){
    const o = os[i]; if (o[1] == null || o[0] < checkFrom) continue;
    while (os[lo][0] < o[0] - 10 * 864e5) lo++;
    let k = 1; for (let j = lo; j < i; j++){ const p = os[j]; if ((p[1] == null || p[1] > o[0]) && !(p[2] != null && p[2] <= o[0])) k++; }
    tests.push([o[0], k, o[1]]);
  }
  const errOf = md => median(tests.map(([t, k, d]) => { const e = etaAt(md, t, k); return e == null ? Infinity : Math.abs(e - d); }));
  // How much should recent weeks count? Try a few and keep the one that was closest on the check orders.
  let md = null;
  for (const hl of [14, 30, 90, 0]) { const m = etaFit(days, todayMs, firstDay, byDay, hl); m.errQ = tests.length ? errOf(m) : null; if (!md || (m.errQ != null && m.errQ < md.errQ)) md = m; }
  const avgWait = tests.length ? tests.reduce((t, [a, , d]) => t + d - a, 0) / tests.length : 0;
  Object.assign(md, { n: tests.length, errA: tests.length ? median(tests.map(([a, , d]) => Math.abs(a + avgWait - d))) : null, avgWait });
  // Use whichever way was closer on these past orders: place in line, or order time + average wait.
  md.use = md.errQ != null && md.errA != null && md.errA < md.errQ ? "avg" : "queue";
  return md;
}
async function loadEta(){
  if (!fdb || !S.today) return;
  try { const c = JSON.parse(localStorage.getItem("dhs.eta") || "null"); if (c && c.day === S.today && c.model && c.model.v === 3 && c.byArea) { S.eta = c.model; S.etaA = c.byArea; return; } } catch(e){}
  try {
    const from = dayKey(Date.parse(S.today + "T12:00:00") - ETA_HISTORY_DAYS * 864e5);
    const snap = await getDocs(query(fsCollection(fdb, "daysum"), where("day", ">=", from), where("day", "<", S.today)));   // the last 6 months
    const flows = []; for (const d of snap.docs) flows.push(...(d.data().flow || []).map(x => Array.isArray(x) ? x : [x.q ?? null, x.d ?? null, x.c ?? null, x.a ?? null]));
    for (const o of (S.all || [])) if (o.day === S.today && !isSelf(o.vehicle) && !isFac(o)) flows.push([o.qAt ?? qAt(o), o.executedAt ?? null, o.status === "Cancelled" ? (o.cancelledAt || -1) : null, areaOf(o)]);
    S.eta = etaModel(flows, S.today);
    // each area's own pace (3 Dec 2026), learned from the days that record the area (days before that get it when the Admin
    // recalculates their month); used for an area's orders once it has enough working days, else the overall pace
    S.etaA = {}; for (const a of AREAS) S.etaA[a] = etaModel(flows.filter(f => f[3] === a), S.today);
    if (!DEMO.on) try { localStorage.setItem("dhs.eta", JSON.stringify({ day: S.today, model: S.eta, byArea: S.etaA })); } catch(e){}
    render();
  } catch(e){ /* no estimate this time; the rest of the dashboard is unaffected */ }
}
const dur = ms => { const m = Math.round(ms / 60000); return m < 60 ? m + " min" : Math.floor(m / 60) + " h" + (m % 60 ? " " + (m % 60) + " min" : ""); };
const r15 = ms => Math.round(ms / 900e3) * 900e3;
function etaWhen(t){
  if (t == null) return "";
  const d = dayKey(t), tm = fmtTime(r15(t));
  if (d === S.today) return tm;
  if (d === dayKey(Date.parse(S.today + "T12:00:00") + 864e5)) return "tomorrow " + tm;
  return new Date(t).toLocaleDateString("en-IN", { weekday: "short" }) + " " + tm;
}
// How far off past estimates usually were (half were closer), rounded to 15 minutes; at least 15 minutes.
// the model for an order: its area's own, once that has learned enough; else everything together
const etaMd = o => { const a = S.etaA && S.etaA[areaOf(o)]; return a && a.ready ? a : S.eta; };
const etaSpread = o => { const md = o ? etaMd(o) : S.eta; const m = Math.max(15, Math.round(((md && (md.use === "avg" ? md.errA : md.errQ)) || 0) / 900e3) * 15); return m < 60 ? m + " min" : Math.floor(m / 60) + " h" + (m % 60 ? " " + (m % 60) + " min" : ""); };
const etaFor = o => { const md = o && etaMd(o); return !(o && o.status === "Pending" && o.queue && md && md.ready) ? null
  : md.use === "avg" ? Math.max(Date.now(), o.orderAt + md.avgWait) : etaAt(md, Date.now(), o.queue); };
const etaSpan = o => { const t = etaFor(o); return t ? `<span class="eta" title="Estimate learned from all past dispatches">${T("Expected")} ~${esc(etaWhen(t))}</span>` : ""; };
function renderEtaBox(){
  const box = $("etaBox"); if (!box) return; const md = S.eta;
  if (!md) { box.innerHTML = `<b>Dispatch time estimate</b><span class="hint">Loading…</span>`; return; }
  if (!md.ready) { box.innerHTML = `<b>Dispatch time estimate</b><span class="hint">Starts once there are ${ETA_MIN_DAYS} working days with dispatches (now: ${md.days}; a working day has at least 3 dispatches spread over an hour or more). If this stays at 0, the Admin runs Recalculate month for this month and last. Until then, no estimate is shown.</span>`; return; }
  const closed = md.closed.map((c, i) => c ? ["Sundays","Mondays","Tuesdays","Wednesdays","Thursdays","Fridays","Saturdays"][i] : "").filter(Boolean);
  box.innerHTML = `<b>Dispatch time estimate</b>
    <span>About <b>${Math.round(md.m / 60000)} min</b> per order (usually ${Math.round(md.lo / 60000)}–${Math.round(md.hi / 60000)}), dispatching ${fmtTime(midnight(Date.now()) + md.start)}–${fmtTime(midnight(Date.now()) + md.end)}${closed.length ? ", none on " + closed.join(", ") : ""}. Learned from ${md.days} working days since ${esc(fmtDay(md.from))}${md.from.slice(0, 4) !== S.today.slice(0, 4) ? " " + md.from.slice(0, 4) : ""}${md.hl ? `, recent weeks counting more (a day ${md.hl} days back counts half)` : ", every day counting the same"}.</span>
    ${md.n ? `<span class="hint">Checked on ${md.n} orders from the last ${ETA_CHECK_DAYS} days: estimating by place in line was off by <b>${dur(md.errQ)}</b> (half the orders were closer than this); using the average wait (${dur(md.avgWait)}) would have been off by <b>${dur(md.errA)}</b>.
      Using <b>${md.use === "avg" ? "the average wait" : "place in line"}</b>, because it was closer.</span>` : ""}
    ${S.etaA ? `<span class="hint"><b>By area:</b> ${AREAS.map(a => { const x = S.etaA[a]; return esc(a) + (x && x.ready ? `: its own pace, about ${Math.round(x.m / 60000)} min per order` : `: learning (${x ? x.days : 0} of ${ETA_MIN_DAYS} working days), uses the overall pace meanwhile`); }).join("; ")}.</span>` : ""}`;
}

// Recompute one day's totals from its full list of orders and save them.
async function syncDay(day){
  if (!S.canWrite || !day || !fdb) return;
  try {
    let list;
    if (S.liveDays.has(day)) list = [...S.live.values()].filter(o => (o.day || dayKey(o.orderAt)) === day).map(norm);
    else {
      const snap = await getDocs(query(fsCollection(fdb, "orders"), where("day", "==", day)));
      const raw = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      for (const [id, o] of S.range.map) if ((o.day || dayKey(o.orderAt)) === day) S.range.map.delete(id);
      if (S.range.from && day >= S.range.from && day <= S.range.to) for (const o of raw) S.range.map.set(o.id, o);
      list = raw.map(norm);
    }
    const s = daySummary(day, list); S.sums.set(day, s);
    await setDoc(fsDoc(fdb, "daysum", day), s);
    render();
  } catch(e){ console.warn("Day totals not saved:", day, e && (e.code || e.message)); /* totals can be rebuilt with Recalculate month */ }
}
// Fire a write without blocking the screen (works offline too), then refresh the affected days' totals.
function commit(promise, days, okMsg, id){
  if (okMsg) toast(okMsg);
  promise.then(() => { for (const d of new Set(days.filter(Boolean))) syncDay(d); })
    .catch(async e => toast(e && e.code === "permission-denied" && id ? await refusedWhy(id) : failMsg(e)));
}
// A change to an order was refused: look at the order as the database has it now and say why, in plain words
// (someone else cancelled it, dispatched it or put it on hold a moment ago; maintenance; view-only). One read.
async function refusedWhy(id){
  if (S.maint && S.maint.on && !S.isAdmin) return "The dashboard is under maintenance, so changes are paused. Try again when it's back.";
  if (!S.canWrite) return "You have view-only access.";
  let o = null;
  try { const s = await getDocFromServer(fsDoc(fdb, "orders", id)); if (!s.exists()) return "Someone deleted this order a moment ago. Nothing was changed."; o = s.data(); } catch(e){}
  if (o) {
    const who = em => em && em !== S.me ? nameOf(em) : em === S.me ? "You" : "Someone", at = t => t ? " at " + fmtDT(t) : "";
    if (o.mark === "Cancelled") return who(o.cancelledBy) + " cancelled this order" + at(o.cancelledAt) + ". Nothing was changed.";
    if (o.dispatchedAt != null) return who(o.dispatchedBy) + " marked this order dispatched" + at(o.dispatchedAt) + ". Nothing was changed.";
    if (o.hold === true) return who(o.holdBy) + " put this order on hold" + at(o.holdAt) + ". Release it first.";
  }
  return failMsg({ code: "permission-denied" });
}

/* ---------- the stock ledger link (16 Nov 2026) ----------
   Marking an order dispatched also records that dispatch in the depot stock ledger, in the same write, so the two can
   never disagree: the depot's physical stock and the dealer's balance go down. Undoing the dispatch, changing a dispatched
   order or deleting it changes or removes that line too (a removed line is kept for the Admin, with who and when).
   The line is stockEntries/ord_<order id>. Staff who aren't on the ledger's list can write it (the database rules check it
   matches the order) but can't read anything in the ledger. Each dispatch also adds its bags to a per-day count by depot
   (dispday/<date>); the ledger checks its own dispatch lines against these counts and shows any gap in red.
   The link starts when the Admin first opens this version (config/stockLink = {from: that time}). Orders dispatched before
   that were entered in the ledger by hand, so changing or undoing them later doesn't touch the ledger.
   The same mapping is in stock.html (the Admin's "Fix from orders"): keep the two the same. */
const STOCK_GODOWN = { "Transport Nagar": "TPN", "Harrawala": "HAR", "Doiwala": "DOI" };
const STOCK_PRODUCT = { "PPC": "PPC", "PPC Black": "BLACK", "OPC 43": "OPC43", "OPC 53": "OPC53", "Super Strong (SS)": "SS", "Weather Protect (WSP)": "WSS" };
const istDay = ms => new Date(ms + 19800000).toISOString().slice(0, 10);   // the date in India
const monthNoOf = d => +d.slice(0, 4) * 12 + +d.slice(5, 7);
const stockOpen = d => monthNoOf(d) >= monthNoOf(istDay(Date.now())) - 1;   // the ledger takes lines for this month and last month only
function stockLineOf(o){
  if (!o || o.dispatchedAt == null || o.mark === "Cancelled") return null;
  const godown = STOCK_GODOWN[o.depot]; if (!godown) return null;
  const items = {};
  for (const it of itemsOf(o)) { const k = STOCK_PRODUCT[it.product], n = Math.round(Number(it.bags) || 0); if (k && n > 0) items[k] = (items[k] || 0) + n; }
  if (!Object.keys(items).length) return null;
  return { type: "dispatch", src: "order", orderId: o.id, date: istDay(o.dispatchedAt), godown, dealer: String(o.dealer || ""), items, target: "",
    ref: (isSelf(o.vehicle) ? "Self" : String(o.vehicle || "")).slice(0, 80) };
}
// One write for an order and its stock line (plus the day counts). before: the order as it is now; upd: the change
// (null = delete the order). If the ledger part is refused (for example the new database rules aren't published yet),
// the order change still goes through on its own: dispatching never waits for the ledger. The Admin's "Fix from orders"
// in the ledger adds whatever is missing.
function orderWrite(id, before, upd){
  const ref = fsDoc(fdb, "orders", id);
  const plain = () => upd === null ? deleteDoc(ref) : updateDoc(ref, upd);
  if (S.linkFrom == null || (before && before.dispatchedAt != null && before.dispatchedAt < S.linkFrom)) return plain();
  const was = stockLineOf(before && { ...before, id });
  const now = upd === null ? null : stockLineOf({ ...(before || {}), ...upd, id });
  if (JSON.stringify(was) === JSON.stringify(now)) return plain();
  const at = new Date().toISOString(), by = S.me || "", month = istDay(Date.now()).slice(0, 7);
  const build = withLine => {
    const b = writeBatch(fdb);
    if (upd === null) b.delete(ref); else b.update(ref, upd);
    let extra = 0;
    const lref = fsDoc(fdb, "stockEntries", "ord_" + id);
    if (withLine) {
      if (now && stockOpen(now.date)) { b.set(lref, { ...now, at, by }); extra++; }
      else if (was && stockOpen(was.date)) { b.delete(lref); extra++; }
      // a line dated in a month the ledger has already closed: the ledger works that month's close out again
      for (const m of new Set([was, now].filter(l => l && stockOpen(l.date) && l.date.slice(0, 7) < month).map(l => l.date.slice(0, 7))))
        b.set(fsDoc(fdb, "stockMarks", m), { at: Date.now(), by });
      // a dispatch taken off the ledger is kept for the Admin: what it was, who took it off and why
      if (was && stockOpen(was.date) && !(now && stockOpen(now.date)))
        b.set(fsDoc(fdb, "stockDeleted", "ord_" + id + "_" + Date.now()), { ...was, by: before.dispatchedBy || "", deletedAt: at, deletedBy: by,
          why: upd === null ? "Order deleted on the dashboard" : upd.mark === "Cancelled" ? "Order cancelled on the dashboard" : "Dispatch undone on the dashboard" });
    }
    // the day's dispatched bags by depot, and by depot and dealer (30 Nov 2026, for the Daily Stock Book): the old line
    // off, the new one on
    const counts = new Map();
    for (const [l, sg] of [[was, -1], [now, 1]]) {
      if (!l || !stockOpen(l.date)) continue;
      const c = counts.get(l.date) || { t: {}, d: {} }; counts.set(l.date, c);
      const dn = l.dealer || "—";
      for (const [k, n] of Object.entries(l.items)) {
        c.t[l.godown] = c.t[l.godown] || {}; c.t[l.godown][k] = (c.t[l.godown][k] || 0) + sg * n;
        const dd = ((c.d[l.godown] = c.d[l.godown] || {})[dn] = c.d[l.godown][dn] || {}); dd[k] = (dd[k] || 0) + sg * n;
      }
    }
    for (const [day, c] of counts) {
      const inc = {}, dinc = {};
      for (const [g, it] of Object.entries(c.t)) for (const [k, n] of Object.entries(it)) if (n) (inc[g] = inc[g] || {})[k] = increment(n);
      for (const [g, ds] of Object.entries(c.d)) for (const [dn, it] of Object.entries(ds)) for (const [k, n] of Object.entries(it))
        if (n) (((dinc[g] = dinc[g] || {})[dn] = dinc[g][dn] || {})[k] = increment(n));
      if (Object.keys(inc).length) { b.set(fsDoc(fdb, "dispday", day), { ...inc, ...(Object.keys(dinc).length ? { dealers: dinc } : {}), date: day, at: Date.now(), by }, { merge: true }); extra++; }
    }
    return extra ? b : null;
  };
  const full = build(true);
  if (!full) return plain();
  return full.commit().catch(e => {
    console.warn("Stock ledger line not saved:", e && (e.code || e.message));
    const counts = build(false);
    return (counts ? counts.commit() : Promise.reject(e)).catch(() => plain());
  });
}

/* ---------- Brief: the Admin's own page (16 Nov 2026) ----------
   Alerts first (each one only when something is off), then yesterday, what's pending, stock by depot and this month's
   checks. Stock figures come from the ledger: whenever someone who can make changes has Stock open, the ledger saves a small
   summary (stockBrief/latest) that only the Admin can read. "Bring up to date" opens the ledger in the background to refresh
   it. Reads: the summary and the limits (2, then only when they change), yesterday's totals (1), this month's deleted
   stock entries (one per entry) when the page is opened. */
const BRIEF_DEFAULTS = { pendingHours: 4, pendencyBags: 1000, reportBy: 11 };
const GNAME = { TPN: "Transport Nagar", HAR: "Harrawala", DOI: "Doiwala" }, BNAME = { TPN: "Transport Nagar", HAR: "Harrawala", DOI: "Doiwala", TPH: "TP + Harrawala" };
const PNAME = { PPC: "PPC", BLACK: "PPC Black", OPC43: "OPC 43", OPC53: "OPC 53", SS: "Super Strong", WSS: "Weather Protect" };
const PORDER = ["PPC", "BLACK", "OPC43", "OPC53", "SS", "WSS"];
S.brief = { cfg: { ...BRIEF_DEFAULTS }, snap: undefined, yday: undefined, deleted: undefined };
const mtx = bags => (bags / 20).toLocaleString("en-IN", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " MT";
const signed = n => (n > 0 ? "+" : n < 0 ? "−" : "") + inr(Math.abs(n));
function pendingByDepot(){
  const out = { TPN: {}, HAR: {}, DOI: {}, "": {} };
  for (const o of S.all || []) {
    if (o.status !== "Pending" && o.status !== "On hold") continue;
    if (isFac(o)) continue;   // straight from the factory: no depot stock needed
    const g = STOCK_GODOWN[o.depot] || "";
    for (const it of itemsOf(o)) { const k = STOCK_PRODUCT[it.product], n = Math.round(Number(it.bags) || 0); if (k && n > 0) out[g][k] = (out[g][k] || 0) + n; }
  }
  return out;
}
function briefAlerts(){
  const A = [], cfg = S.brief.cfg, snap = S.brief.snap, now = Date.now(), today = istDay(now);
  const late = (S.all || []).filter(o => o.status === "Pending" && !isFac(o) && workMs(o.qAt, now) > cfg.pendingHours * 3600e3);
  if (late.length) A.push({ title: `${late.length} order${late.length > 1 ? "s" : ""} waiting more than ${cfg.pendingHours} working hours`, act: "queue",
    lines: late.slice(0, 8).map(o => `${o.token ? ofDay(o) : fmtDay(o.day)} · ${o.dealer || "–"} · ${o.party || ""} · ${o.bags} bags · waiting ${hm(workMs(o.qAt, now))}`)
      .concat(late.length > 8 ? [`and ${late.length - 8} more`] : []) });
  // areas (3 Dec 2026): open orders nobody but the Admin can see, and team members whose areas aren't ticked yet
  const noArea = (S.all || []).filter(o => !areaOf(o) && ["Pending", "On hold", "Scheduled"].includes(o.status));
  if (noArea.length) A.push({ title: `${noArea.length} open order${noArea.length > 1 ? "s have" : " has"} no dispatch area`, act: "queue",
    lines: [`Only you can see ${noArea.length > 1 ? "them" : "it"}. Pick the area at the top of the queue; the order then goes to that area's people.`,
      ...noArea.slice(0, 5).map(o => `${o.token ? ofDay(o) : fmtDay(o.day)} · ${o.dealer || "–"} · ${o.party || ""} · ${o.bags} bags`)] });
  const unset = S.members.filter(m => m.role !== "admin" && !Array.isArray(m.areas));
  if (unset.length) A.push({ amber: true, title: `Tick the dispatch areas of ${unset.length} ${unset.length > 1 ? "people" : "person"}`, lines: [
    `Until you do, they see every area: ${unset.map(m => m.name || m.id).join(", ")}.`, "Settings → Team & emails → Dispatch areas."] });
  if (snap === null) { A.push({ amber: true, title: "Stock figures aren't here yet", lines: ["Press Bring up to date below, or open Stock once. After that Stock keeps them up to date here."] }); return A; }
  if (!snap) return A;
  const ist = new Date(now + 19800000), hour = ist.getUTCHours() + ist.getUTCMinutes() / 60, book = snap.book;
  // the Daily Stock Book (30 Nov 2026): the morning upload, its checks, audits due, names to match
  if (book) {
    const v = book.verify && book.verify.date === today ? book.verify : null, reg = book.register, regToday = reg && istDay(Date.parse(reg.at)) === today;
    const unc = snap.today === today ? (book.uncounted || []) : ["Transport Nagar", "Harrawala", "Doiwala"];
    if (hour >= cfg.reportBy && (!v || !regToday || unc.length)) A.push({ title: "Morning upload not done", act: "stock", lines: [
      v ? `SAP stock of today: uploaded by ${v.by}, ${fmtDT(Date.parse(v.at))}` : "SAP stock of today: not uploaded",
      regToday ? `Sale register: uploaded ${fmtDT(Date.parse(reg.at))}` : "Sale register: not uploaded today" + (reg ? ` (last ${fmtDT(Date.parse(reg.at))})` : ""),
      unc.length ? "Physical stock not counted today: " + unc.join(", ") : "Physical stock: all three depots counted",
      `Due by ${cfg.reportBy}:00` + (book.remind ? `. ${book.remind} does it.` : ".") + (snap.today !== today ? " (Stock hasn't been opened today.)" : "")] });
    if (v && v.spot === false) A.push({ title: "This morning's spot check failed", act: "stock", lines: [`${v.by}'s spot-check answer differed from the figure about to be saved. It was looked at again before saving; check today's SAP stock against the screenshot on Stock → Day sheet.`] });
    if (v && v.how === "typed") A.push({ amber: true, title: "This morning's SAP stock was typed by hand", lines: [`${v.by} typed every figure instead of uploading the screenshot, so no picture is kept. Ask for the screenshot and compare.`] });
    else if (v && v.typedRows) A.push({ amber: true, title: "Part of this morning's SAP stock was typed by hand", lines: [`${v.by} typed ${v.typedRows} depot row${v.typedRows > 1 ? "s" : ""} the screenshot reading couldn't find. The screenshot is kept on Stock → Day sheet.`] });
    // the stock check (2 Dec 2026): physical − SAP should equal the dealer balances
    const sc = book.stockCheck && book.stockCheck.date === today ? book.stockCheck : null;
    if (sc && sc.realBags) A.push({ title: sc.realText ? `Stock check: ${sc.realText}, not explained` : `Stock check: ${inr(sc.realBags)} bags not explained`, act: "stock", lines: [...(sc.notes || []).filter(n => !/^CROSS-LIFT/.test(n)),
      sc.reason ? `Reason${sc.by ? " (" + sc.by + ")" : ""}: ${sc.reason}` : "No reason given yet."] });
    if ((book.checks || []).length) A.push({ title: `${book.checks.length} stock check${book.checks.length > 1 ? "s" : ""} in the last 7 days`, act: "stock", lines: book.checks.slice(0, 8) });
    if ((book.auditsDue || []).length) A.push({ amber: true, title: "Physical stock count due", lines: book.auditsDue.map(x => x + ": count the godown and enter it on Stock → Morning upload → Physical stock.") });
    // a new dealer's SAP code has opened: link them so their earlier dispatches meet the bill (2 Dec 2026)
    if ((book.newSap || []).length && (book.waiting || []).length) A.push({ amber: true, title: "New in SAP: link a waiting dealer", act: "stock", lines: [
      ...book.newSap.map(f => `${f.name} · ${f.code}, first bill ${fmtDay(f.first)}`),
      `Waiting for their SAP code: ${book.waiting.join(", ")}. If one of these is the same dealer, link it on Stock → Setup → Dealers.`] });
    if (book.unmatchedDash || book.unmatchedProd || book.unmatchedSheet) A.push({ amber: true, title: "Names to match on Stock → Setup", act: "stock", lines: [
      book.unmatchedSheet ? `${book.unmatchedSheet} name${book.unmatchedSheet > 1 ? "s" : ""} on the starting dealer sheet not linked to a SAP dealer: ${book.unmatchedSheet > 1 ? "their opening balances sit" : "its opening balance sits"} on a separate row from the billing.` : "",
      book.unmatchedDash ? `${book.unmatchedDash} dashboard dealer name${book.unmatchedDash > 1 ? "s" : ""} not matched to a SAP dealer: their dispatches don't reach their billing.` : "",
      book.unmatchedProd ? `${book.unmatchedProd} SAP product name${book.unmatchedProd > 1 ? "s" : ""} not matched to your products: left out of the stock.` : ""].filter(Boolean) });
  }
  else if (hour >= cfg.reportBy) {
    const miss = ["TPN", "HAR", "DOI"].filter(g => (snap.reports || {})[g] !== today);
    if (miss.length) A.push({ title: `No SAP report today for ${miss.map(g => GNAME[g]).join(", ")}`, lines: [`Due by ${cfg.reportBy}:00, on Stock → Opening Balance.` + (snap.today !== today ? " (The ledger hasn't been opened today.)" : "")] });
  }
  const pend = pendingByDepot(), short = [];
  for (const g of ["TPN", "HAR", "DOI"]) for (const k of PORDER) {
    const need = pend[g][k] || 0, have = (((snap.stock || {})[g] || {})[k] || {}).phys || 0;
    if (need > have) short.push(`${GNAME[g]} · ${PNAME[k]}: pending orders ${inr(need)} bags, ${book ? "godown" : "physical"} stock ${inr(have)} (${inr(need - have)} short)`);
  }
  for (const k of PORDER) {
    const need = ["TPN", "HAR", "DOI", ""].reduce((a, g) => a + (pend[g][k] || 0), 0), have = ["TPN", "HAR", "DOI"].reduce((a, g) => a + ((((snap.stock || {})[g] || {})[k] || {}).phys || 0), 0);
    if (pend[""][k] && need > have) short.push(`All depots · ${PNAME[k]}: pending orders ${inr(need)} bags (${inr(pend[""][k])} with no depot yet), ${book ? "godown" : "physical"} stock ${inr(have)}`);
  }
  if (short.length) A.push({ title: "Stock below pending orders", lines: short });
  const over = [];
  for (const [bk, list] of Object.entries(snap.pend || {})) for (const [name, n] of Object.entries(list || {})) if (-n > cfg.pendencyBags) over.push([name, bk, -n]);
  over.sort((a, b) => b[2] - a[2]);
  if (over.length) A.push({ title: `${over.length} dealer${over.length > 1 ? "s" : ""} with pendency above ${inr(cfg.pendencyBags)} bags`, lines: over.slice(0, 10).map(([n, bk, v]) => `${n} (${BNAME[bk] || bk}): ${inr(v)} bags pendency (${mtx(v)})`) });
  const rec = [];
  for (const [bk, gap] of Object.entries(snap.recon || {})) { const ks = PORDER.filter(k => gap[k]); if (ks.length) rec.push(`${BNAME[bk] || bk}: ${ks.map(k => PNAME[k] + " " + signed(gap[k])).join(", ")} bags`); }
  if (rec.length) A.push({ title: "Dealer balances don't match the stock", lines: rec.concat(["Dealers' total vs physical − SAP stock, by product. Fix on Stock with a Correction."]) });
  const tal = [];
  for (const [g, t] of Object.entries(snap.tally || {})) {
    const off = (m, lab) => { const ks = PORDER.filter(k => m && m[k]); return ks.length ? lab + " " + ks.map(k => PNAME[k] + " " + signed(m[k])).join(", ") : ""; };
    const txt = [off(t.sap, "SAP"), off(t.phys, "physical")].filter(Boolean).join("; ");
    if (txt) tal.push(`${GNAME[g]} (${fmtDay(t.date)}): ledger vs report ${txt} bags`);
  }
  if (tal.length) A.push({ title: "Stock report doesn't tally with the ledger", lines: tal });
  const gaps = snap.gaps || [];
  if (gaps.length) A.push({ title: `Orders and the stock ledger differ on ${gaps.length} depot-day${gaps.length > 1 ? "s" : ""} this month`, act: "stock",
    lines: gaps.slice(0, 8).map(x => `${fmtDay(x.date)} · ${GNAME[x.g]}: orders ${inr(x.orders)} bags, ledger ${inr(x.ledger)}` + (x.manual ? ` (${inr(x.manual)} entered by hand)` : "")) });
  return A;
}
function renderBrief(){
  const tab = $("briefTab"); if (!tab || !S.isAdmin) return;
  const A = briefAlerts(), red = A.filter(a => !a.amber).length;
  $("bn").textContent = red || "";
  if (S.view !== "brief") return;
  const now = Date.now(), snap = S.brief.snap;
  $("briefAlerts").innerHTML = A.length ? A.map(a => `<div class="balert${a.amber ? " amber" : ""}" role="alert"><b>${esc(a.title)}</b><ul>${a.lines.map(l => `<li>${esc(l)}</li>`).join("")}</ul>${a.act === "queue" ? `<div class="actions"><button class="btn sm" type="button" data-act="brief-queue">Open the queue</button></div>` : a.act === "stock" ? `<div class="actions"><button class="btn sm" type="button" data-act="brief-stock">Open Stock</button></div>` : ""}</div>`).join("")
    : `<div class="balert ok"><b>Nothing needs your attention right now.</b></div>`;
  // yesterday
  const yk = dayKey(Date.parse(S.today + "T12:00:00") - 864e5), y = S.brief.yday && S.brief.yday.total;
  $("briefYdayTitle").textContent = "Yesterday · " + fmtDay(yk);
  const tile = (lab, val, sub, cls) => `<div class="kpi${cls ? " " + cls : ""}"><span>${lab}</span><b>${val}</b><small>${sub || ""}</small></div>`;
  $("briefYday").innerHTML = S.brief.yday === undefined ? `<p class="hint">Loading…</p>` : !y ? tile("Orders", "0", "no orders") + tile("Dispatched", "0", "") + tile("Cancelled", "0", "") + tile("Avg time taken", "–", "")
    : tile("Orders", inr(y.n), inr(y.bags + y.cbags) + " bags") + tile("Dispatched", inr(y.Dispatched), "of these orders")
      + tile("Cancelled", inr(y.Cancelled), inr(y.cbags) + " bags", "cxl") + tile("Avg time taken", y.tn ? hm(y.tsum / y.tn) : "–", "order → dispatch");
  // pending now
  const all = S.all || [], P = all.filter(o => o.status === "Pending"), H = all.filter(o => o.status === "On hold"), Sc = all.filter(o => o.status === "Scheduled");
  const oldest = P.reduce((m, o) => Math.max(m, workMs(o.qAt, now)), 0);
  $("briefPend").innerHTML = tile("Pending", inr(P.length), inr(bagsOf(P)) + " bags", "hot") + tile("On hold", inr(H.length), inr(bagsOf(H)) + " bags", "held")
    + tile("Scheduled", inr(Sc.length), inr(bagsOf(Sc)) + " bags", "sch") + tile("Longest wait", P.length ? hm(oldest) : "–", "working hours");
  // stock by depot
  const pend = pendingByDepot(), sum = o => PORDER.reduce((a, k) => a + (o[k] || 0), 0);
  const bk = snap && snap.book;
  $("briefStockNote").textContent = snap === undefined ? "Loading…" : !snap ? "No stock figures yet. Press Bring up to date." :
    `As of ${fmtDT(snap.at)}${snap.today !== istDay(now) ? " (Stock hasn't been opened today)" : ""}. ` + (bk ? (bk.status === "closed" ? `Closing of ${fmtDay(bk.day)}. ` : bk.status === "today" ? `Opening of ${fmtDay(bk.day)} (nothing live: today's dispatches count after 12 am). ` : `Closing of ${fmtDay(bk.day)} before its arrivals, which come with the next SAP stock. `) : "")
    + `Pending orders: pending and on hold, by their dispatch depot.` + (sum(pend[""]) ? ` ${inr(sum(pend[""]))} bags of pending orders have no depot yet.` : "");
  $("briefStock").innerHTML = !snap ? "" : ["TPN", "HAR", "DOI"].map(g => {
    const st = (snap.stock || {})[g] || {}, sap = PORDER.reduce((a, k) => a + ((st[k] || {}).sap || 0), 0), ph = PORDER.reduce((a, k) => a + ((st[k] || {}).phys || 0), 0), pb = sum(pend[g]);
    const rep = (snap.reports || {})[g];
    return `<tr><td>${GNAME[g]}</td><td class="num">${mtx(sap)}</td><td class="num">${mtx(ph)}</td><td class="num ${pb > ph ? "red" : ""}">${mtx(pb)}</td><td class="${rep === istDay(now) ? "okc" : "red"}">${rep ? fmtDay(rep) : "none this month"}</td></tr>`;
  }).join("");
  // this month's checks
  const gaps = (snap && snap.gaps) || [], cor = (snap && snap.corrections) || [], del = S.brief.deleted;
  const table = (head, rows) => `<div class="tscroll"><table><thead><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  if (bk) {
    const v = bk.verify && bk.verify.date === istDay(now) ? bk.verify : null;
    let hb = `<div><h4>This morning's upload</h4>` + (!v ? `<p class="hint">The SAP stock of today isn't uploaded yet.</p>`
      : `<p class="hint">SAP stock checked by ${esc(v.by)} at ${esc(fmtDT(Date.parse(v.at)).split(", ")[1] || "")}: ${v.how === "photo" ? `${inr(v.flagged || 0)} figure${v.flagged === 1 ? "" : "s"} flagged, ${inr(v.corrected)} corrected` : "typed by hand"}, spot check ${v.spot == null ? "–" : v.spot ? "passed" : "failed"}.</p>`)
      + (bk.register ? `<p class="hint">Sale register: uploaded ${esc(fmtDT(Date.parse(bk.register.at)))}, invoices up to ${esc(fmtDay(bk.register.upto))}.</p>` : "") + `</div>`;
    hb += `<div><h4>Stock checks, last 7 days</h4>` + (!(bk.checks || []).length ? `<p class="hint">Every depot-day adds up: what arrived by the SAP stock fits the transit, and no godown stock is below zero.</p>`
      : `<ul class="hint">${bk.checks.map(c => `<li>${esc(c)}</li>`).join("")}</ul>`) + `</div>`;
    hb += `<div><h4>Adjustments (${cor.length})</h4>` + (!cor.length ? `<p class="hint">None this month.</p>`
      : table(["Date", "Depot", "Adjusted", "Bags", "Reason", "By"], cor.map(c => `<tr><td>${fmtDay(c.date)}</td><td>${GNAME[c.godown] || ""}</td><td>${esc(c.what)}</td><td class="num">${signed(c.bags)}</td><td>${esc(c.reason || "")}</td><td>${esc(nameOf(c.by))}</td></tr>`))) + `</div>`;
    $("briefChecks").innerHTML = hb;
    return;
  }
  let h = `<div><h4>Orders vs stock ledger</h4>` + (!snap ? `<p class="hint">Needs the stock figures.</p>` : !gaps.length ? `<p class="hint">Every depot-day matches: bags dispatched in orders = bags dispatched in the ledger.</p>`
    : table(["Date", "Depot", "Orders (bags)", "Ledger (bags)", "Entered by hand"], gaps.map(x => `<tr><td>${fmtDay(x.date)}</td><td>${GNAME[x.g]}</td><td class="num">${inr(x.orders)}</td><td class="num red">${inr(x.ledger)}</td><td class="num">${x.manual ? inr(x.manual) : ""}</td></tr>`))) + `</div>`;
  h += `<div><h4>Corrections (${cor.length})</h4>` + (!cor.length ? `<p class="hint">None this month.</p>`
    : table(["Date", "Depot", "Corrected", "Bags", "Reason", "By"], cor.map(c => `<tr><td>${fmtDay(c.date)}</td><td>${GNAME[c.godown] || ""}</td><td>${esc(c.what)}</td><td class="num">${signed(c.bags)}</td><td>${esc(c.reason || "")}</td><td>${esc(nameOf(c.by))}</td></tr>`))) + `</div>`;
  h += `<div><h4>Deleted stock entries${del ? ` (${del.length})` : ""}</h4>` + (del === undefined ? `<p class="hint">Loading…</p>` : del === null ? `<p class="hint">Couldn't load them. Check your connection.</p>` : !del.length ? `<p class="hint">None this month.</p>`
    : table(["Entry date", "Type", "Depot", "Dealer", "Bags", "Saved by", "Deleted", "Why"], del.map(d => `<tr><td>${fmtDay(d.date)}</td><td>${esc(d.type)}</td><td>${GNAME[d.godown] || ""}</td><td>${esc(d.dealer || "")}</td><td class="num">${inr(Object.values(d.items || {}).reduce((a, b) => a + (+b || 0), 0))}</td><td>${esc(nameOf(d.by))}</td><td>${esc(nameOf(d.deletedBy))}, ${esc(fmtDT(Date.parse(d.deletedAt)))}</td><td>${esc(d.why || "Deleted in the ledger")}</td></tr>`))) + `</div>`;
  $("briefChecks").innerHTML = h;
}
async function openBrief(){
  renderBrief();
  const yk = dayKey(Date.parse(S.today + "T12:00:00") - 864e5);
  const live = S.liveDays.has(yk) ? daySumFor(yk) : S.sums.get(yk);
  if (live) S.brief.yday = live;
  else { try { const d = await getDoc(fsDoc(fdb, "daysum", yk)); S.brief.yday = d.exists() ? d.data() : null; } catch(e){ S.brief.yday = null; } }
  const m0 = istDay(Date.now()).slice(0, 7) + "-01T00:00:00+05:30", from = new Date(Date.parse(m0)).toISOString();
  if (S.brief.snap && S.brief.snap.book) S.brief.deleted = [];   // the Daily Stock Book has no deleted entries to show (30 Nov 2026)
  else try { const q = await getDocs(query(fsCollection(fdb, "stockDeleted"), where("deletedAt", ">=", from))); S.brief.deleted = q.docs.map(d => d.data()).sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt))); }
  catch(e){ S.brief.deleted = null; }
  renderBrief();
}
function renderBriefLimits(){
  const c = S.brief.cfg, f = $("briefLimits");
  f.innerHTML = `<div class="fld"><label for="bl-hours">Order waiting longer than (working hours)</label><input id="bl-hours" type="number" min="1" max="48" step="0.5" value="${c.pendingHours}"></div>
    <div class="fld"><label for="bl-pend">Dealer pendency above (bags)</label><input id="bl-pend" type="number" min="0" step="10" value="${c.pendencyBags}"></div>
    <div class="fld"><label for="bl-rep">SAP report due by (hour, India)</label><input id="bl-rep" type="number" min="6" max="20" step="1" value="${c.reportBy}"></div>
    <div class="fld"><button class="btn primary" type="submit">Save limits</button></div>`;
}

/* ---------- products (18 Nov 2026) ----------
   The list lives in config/products: { list: [{ name, key, label, active }] }. The Admin adds products on Settings →
   Products. name = what orders show; key = the product's name inside the stock ledger (the first six keep the keys they
   always had); label = its column heading on the ledger's dealer sheet. A product taken off the order form stays on old
   orders and in the ledger. Until the Admin first saves the list, the six below are used. New products show everywhere
   products do: the order form, order lists, WhatsApp, Excel and the emails (as "name × bags"), the stock ledger's columns
   (it reads this list when it opens) and the Brief. */
const BASE_PRODUCTS = [
  { name: "PPC", key: "PPC", label: "PPC", active: true },
  { name: "PPC Black", key: "BLACK", label: "BLACK", active: true },
  { name: "OPC 43", key: "OPC43", label: "OPC 43", active: true },
  { name: "OPC 53", key: "OPC53", label: "OPC 53", active: true },
  { name: "Super Strong (SS)", key: "SS", label: "S.S", active: true },
  { name: "Weather Protect (WSP)", key: "WSS", label: "W.S", active: true },
];
S.products = BASE_PRODUCTS.map(p => ({ ...p }));
let productKeysSeen = null;
function productKeyFor(name, used){
  const k = (String(name).toUpperCase().replace(/[^A-Z0-9]/g, "") + "XX").slice(0, 10);
  let key = k.replace(/X+$/, "").length >= 2 ? k.replace(/X+$/, "") : k.slice(0, 2), n = 2;
  while (used.has(key)) key = k.slice(0, 9) + n++;
  return key;
}
function applyProducts(list){
  const ok = Array.isArray(list) ? list.filter(p => p && typeof p.name === "string" && p.name && /^[A-Z0-9]{2,12}$/.test(p.key || "")) : [];
  S.products = ok.length ? ok : BASE_PRODUCTS.map(p => ({ ...p }));
  PRODUCTS.splice(0, PRODUCTS.length, ...S.products.filter(p => p.active !== false).map(p => p.name));
  for (const p of S.products) { STOCK_PRODUCT[p.name] = p.key; if (!PNAME[p.key]) PNAME[p.key] = p.name; if (!PORDER.includes(p.key)) PORDER.push(p.key); }
  refreshProductSelects();
  // the ledger reads the list when it opens: open it again if a product was added
  const keys = S.products.map(p => p.key).join(",");
  if (productKeysSeen !== null && keys !== productKeysSeen) { const f = $("stockFrame"); if (f && f.dataset.on) { closeStockFrame(); if (S.view === "stock") openStockFrame(); } }
  productKeysSeen = keys;
  renderProducts(); renderBrief();
}
function refreshProductSelects(){
  document.querySelectorAll("select.it-prod").forEach(sel => {
    const cur = sel.value, opts = [...PRODUCTS, ...(cur && !PRODUCTS.includes(cur) ? [cur] : [])];
    sel.innerHTML = `<option value="">Select product</option>` + opts.map(n => `<option ${n === cur ? "selected" : ""}>${esc(n)}</option>`).join("");
  });
}
function renderProducts(){
  const box = $("productList"); if (!box || !S.isAdmin) return;
  const on = S.products.filter(p => p.active !== false).length;
  $("productCount").textContent = `(${on} on the order form)`;
  box.innerHTML = S.products.map((p, i) => `<div class="row prow"><span class="pnum">${i + 1}</span>
    <div class="main"><b>${esc(p.name)}</b><div class="meta"><span>Dealer-sheet column: ${esc(p.label || p.name)}</span>${p.active === false ? `<span class="off">Not on the order form</span>` : `<span>On the order form</span>`}</div></div>
    <button class="btn sm" type="button" data-act="prod-toggle" data-i="${i}">${p.active === false ? "Put back on the order form" : "Take off the order form"}</button></div>`).join("");
}
async function saveProducts(list, msg){
  try { await setDoc(fsDoc(fdb, "config", "products"), { list, updatedBy: S.me || null, updatedAt: Date.now() }); toast(msg); return true; }
  catch(ex){ toast(failMsg(ex)); return false; }
}
// the headings: on a phone they sit in an even grid, 3 to a row; 5 headings go 3 + 2, 4 go 2 + 2
function layoutTabs(){
  const vis = [...document.querySelectorAll("#tabs .tab")].filter(t => !t.hidden), n = vis.length;
  const spans = n === 5 ? [2, 2, 2, 3, 3] : n === 4 ? [3, 3, 3, 3] : n === 2 ? [3, 3] : n === 1 ? [6] : vis.map(() => 2);
  vis.forEach((t, i) => t.style.setProperty("--span", String(spans[i] || 2)));
}

/* ---------- render: shared bits ---------- */
function dealerOptions(sel, withAll){
  const cur = sel.value;
  const names = S.dealers.map(d => d.name).filter(Boolean);
  let h = withAll ? '<option value="*">All dealers</option>' : '<option value="">Select dealer</option>';
  h += names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
  sel.innerHTML = h;
  sel.value = [...sel.options].some(o => o.value === cur) ? cur : (withAll ? "*" : "");
}
const pill = s => `<span class="pill ${s.replace(/\s+/g, "")}">${s}</span>`;
const plate = v => !v ? "" : isSelf(v) ? `<span class="plate self" title="Customer's own vehicle">Self</span>` : `<span class="plate">${esc(v)}</span>${trackBtn(v)}`;
// Orders are numbered within their day: "3rd order of 25 Oct". The place in the dispatch line is "4th in line".
function ordSuffix(n){ return [11, 12, 13].includes(n % 100) ? "th" : ({ 1: "st", 2: "nd", 3: "rd" })[n % 10] || "th"; }
const ordHTML = n => n == null ? "–" : S.lang === "hi" ? String(n) : `${n}<sup class="ord">${ordSuffix(n)}</sup>`;
const ofDay = o => o.token ? `${ordinal(o.token)} order of ${fmtDay(o.day)}` : "";
const tok = o => `<span class="tok" title="${o.token ? esc(ofDay(o)) : ""}"><span class="tn">${ordHTML(o.token)}</span><small>${esc(fmtDay(o.day))}</small></span>`;

/* ---------- vehicles & GPS links ---------- */
const LINK_DAYS = 7; // WheelsEye share links appear to last 7 days
const normV = v => String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
// "Self": the customer sends their own vehicle (DHS pays a nominal freight). Always offered at the bottom of the vehicle
// list; counts as the vehicle at dispatch; left out of average time taken and of the dispatch-time estimate.
const SELF = "Self";
const isSelf = v => normV(v) === "SELF";
function vehicleOf(v){ const k = normV(v); return k ? S.vehicles.find(x => normV(x.no) === k) : null; }
// A link lasts 7 days unless a "valid until" date was entered (WheelsEye support can give longer links).
function linkAge(x){ const end = x.until || (x.addedAt || 0) + LINK_DAYS * 864e5, left = end - Date.now(); return { left, days: Math.ceil(left / 864e5), end }; }
const fmtDate = ms => new Date(ms).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
// WheelsEye links carry the truck number in the token (base64 pieces, e.g. "UK07AB1234" + "chasingIt!" + an id).
// Used only to fill in and double-check the vehicle number; if the format ever changes, nothing breaks.
function linkVehicle(link){
  try {
    const tk = (new URL(link).searchParams.get("token") || "").replace(/ /g, "+");
    const txt = tk.split(/(?<==)(?=[^=])/).map(p => atob(p)).join("");
    const v = txt.includes("chasingIt!") ? txt.split("chasingIt!")[0] : "";
    return /^[A-Z0-9]{6,12}$/i.test(v) ? v.toUpperCase() : "";
  } catch(e){ return ""; }
}
const spacedPlate = v => { const m = normV(v).match(/^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/); return m ? [m[1] + m[2], m[3], m[4]].filter(Boolean).join(" ") : v; };
function trackBtn(v){
  const x = vehicleOf(v); if (!x || !x.link) return "";
  const { left } = linkAge(x);
  return left > 0 ? `<a class="btn sm track" href="${esc(x.link)}" target="_blank" rel="noopener noreferrer">Track</a>`
    : `<a class="btn sm track old" href="${esc(x.link)}" target="_blank" rel="noopener noreferrer" title="This link may have expired. Paste a fresh one under Settings → Vehicles.">Track (old link)</a>`;
}
function renderVehicles(){
  const box = $("vehicleBox"); if (!box) return;
  if (box.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
  const list = S.vehicles.slice().sort((a, b) => normV(a.no).localeCompare(normV(b.no)));
  const rows = list.map(x => { const { left, days } = linkAge(x);
    const st = !x.link ? '<span class="vstat none">No link</span>' : left <= 0 ? '<span class="vstat gone">Expired, paste a new link</span>'
      : days <= 2 ? `<span class="vstat soon">Expires in ${days} day${days > 1 ? "s" : ""}</span>`
      : x.until ? `<span class="vstat ok">Active till ${esc(fmtDate(x.until))}</span>` : `<span class="vstat ok">Active, ${days} days left</span>`;
    return `<tr><td class="nowrap"><span class="plate">${esc(x.no)}</span>${x.link ? ` <a class="btn sm track" href="${esc(x.link)}" target="_blank" rel="noopener noreferrer">Track</a>` : ""}</td><td>${esc(x.driver || "")}${x.driverPhone ? `<div class="hint">${esc(x.driverPhone)}</div>` : ""}</td><td>${st}</td><td>${x.link ? esc(fmtDT(x.addedAt)) : "–"}</td>
      <td class="nowrap">${S.isAdmin ? `<button class="btn sm" data-act="veh-admin-edit" data-no="${esc(x.no)}">Edit</button> <button class="btn sm danger" data-act="veh-del" data-no="${esc(x.no)}">Remove</button>`
        : S.canVehicles ? `<button class="btn sm" data-act="veh-edit" data-no="${esc(x.no)}">${x.link ? "New link" : "Add link"}</button>` : ""}</td></tr>`; }).join("");
  const selfRow = `<tr class="dim"><td class="nowrap"><span class="plate self">Self</span></td><td colspan="3"><span class="hint">Customer's own vehicle. Always at the bottom of the vehicle list; built in, can't be removed. Not counted in average time taken.</span></td><td></td></tr>`;
  box.innerHTML = `<div style="display:grid;gap:14px">
    ${list.length ? "" : `<div class="empty"><b>No trucks saved yet</b>${S.canVehicles ? "Add a truck number below (its WheelsEye link is optional)." : "Staff add vehicles here."}</div>`}
    <div class="tscroll"><table><thead><tr><th>${T("Vehicle")}</th><th>${T("Driver")}</th><th>${T("Link status")}</th><th>${T("Link added")}</th><th></th></tr></thead><tbody>${rows}${selfRow}</tbody></table></div>
    ${S.canVehicles ? `<form class="vform" id="vehicleForm">
      <div class="fld vlink"><div class="lblrow"><label for="v-link">${T("WheelsEye tracking link")}</label><span class="lblnote">optional</span></div><input id="v-link" type="url" placeholder="https://wheelseye.com/ui/track?token=..."><span class="hint" id="v-check"></span></div>
      <div class="fld"><label for="v-no">${T("Vehicle no.")} <span class="req">*</span></label><input id="v-no" required placeholder="UK07 CD 2280" style="text-transform:uppercase"></div>
      <div class="fld"><label for="v-driver">${T("Driver")}</label><input id="v-driver" placeholder="Name"></div>
      <div class="fld"><label for="v-dphone">${T("Driver's phone")}</label><input id="v-dphone" inputmode="tel" placeholder="98xxxxxxxx"></div>
      <div class="fld"><div class="lblrow"><label for="v-until">${T("Link valid until")}</label><span class="lblnote">empty = 7 days</span></div><input id="v-until" type="date" min="${S.today}"></div>
      <div class="fld vsave"><button class="btn primary" type="submit">Save vehicle</button></div></form>`
      : `<p class="hint">You can't add or change vehicles.</p>`}${S.canVehicles && !S.isAdmin ? `<p class="hint">You can add vehicles and paste new links. Only the Admin can edit all of a vehicle's details or remove one.</p>` : ""}</div>`;
}
// Admin: change any detail of a saved vehicle (number, driver, driver's phone, link, valid until).
function openVehEdit(no){
  const x = S.vehicles.find(v => v.no === no); if (!x || !S.isAdmin) return;
  const ud = x.until ? dayKey(x.until) : "";
  $("sheetCard").innerHTML = `<div><h3>Edit vehicle</h3><p class="sub">Orders already saved keep the vehicle number they were entered with.</p></div>
    <form class="grid" id="vehEditForm" data-no="${esc(x.no)}">
      <div class="fld h"><label for="ve-no">${T("Vehicle no.")} <span class="req">*</span></label><input id="ve-no" required value="${esc(x.no)}" style="text-transform:uppercase"></div>
      <div class="fld h"><label for="ve-driver">${T("Driver")}</label><input id="ve-driver" value="${esc(x.driver || "")}"></div>
      <div class="fld h"><label for="ve-dphone">${T("Driver's phone")}</label><input id="ve-dphone" inputmode="tel" value="${esc(x.driverPhone || "")}"></div>
      <div class="fld h"><div class="lblrow"><label for="ve-until">${T("Link valid until")}</label><span class="lblnote">empty = 7 days</span></div><input id="ve-until" type="date" value="${ud}"></div>
      <div class="fld wide"><div class="lblrow"><label for="ve-link">${T("WheelsEye tracking link")}</label><span class="lblnote">optional</span></div><input id="ve-link" type="url" value="${esc(x.link || "")}" placeholder="https://wheelseye.com/ui/track?token=..."></div>
      <div class="actions wide fld"><button class="btn primary" type="submit">Save changes</button><button class="btn" type="button" data-act="close">Close</button></div>
    </form>`;
  $("sheet").hidden = false; $("sheet").dataset.id = "";
}
document.addEventListener("submit", async e => {
  if (e.target.id !== "vehEditForm") return; e.preventDefault();
  const was = e.target.dataset.no, x = S.vehicles.find(v => v.no === was); if (!x) return closeSheet();
  const no = $("ve-no").value.trim().toUpperCase().replace(/\s+/g, " "), link = $("ve-link").value.trim(), ud = $("ve-until").value;
  if (!normV(no)) return toast("Enter the vehicle number.");
  if (isSelf(no)) return toast("Self is built in. It doesn't need saving.");
  if (S.vehicles.some(v => v !== x && normV(v.no) === normV(no))) return toast(no + " is already saved as another vehicle.");
  if (link && !/^https:\/\/\S+$/.test(link)) return toast("Paste the full tracking link, starting with https://");
  const until = ud ? Date.parse(ud + "T23:59:59+05:30") : null, oldUd = x.until ? dayKey(x.until) : "";
  if (ud && ud !== oldUd && ud < S.today) return toast("The valid-until date can't be in the past.");
  const newLink = link !== (x.link || "");
  const rec = { ...x, no, driver: $("ve-driver").value.trim(), driverPhone: $("ve-dphone").value.trim(), link,
    addedAt: newLink && link ? Date.now() : x.addedAt, by: newLink ? S.me : x.by };
  if (until) rec.until = until; else delete rec.until;
  try { await saveVehicles(S.vehicles.map(v => v === x ? rec : v)); closeSheet(); toast("Vehicle " + no + " saved"); } catch(ex){}
});
async function saveVehicles(list){
  try { await setDoc(fsDoc(fdb, "config", "vehicles"), { list }); } catch(ex){ toast(failMsg(ex)); throw ex; }
}
document.addEventListener("submit", async e => {
  if (e.target.id !== "vehicleForm") return; e.preventDefault();
  const no = $("v-no").value.trim().toUpperCase().replace(/\s+/g, " "), link = $("v-link").value.trim(), driver = $("v-driver").value.trim(), dphone = $("v-dphone").value.trim();
  if (!normV(no)) return toast("Enter the vehicle number.");
  if (isSelf(no)) return toast("Self is built in. It doesn't need saving.");
  if (link && !/^https:\/\/\S+$/.test(link)) return toast("Paste the full tracking link, starting with https://");
  const ud = $("v-until").value, until = ud ? Date.parse(ud + "T23:59:59+05:30") : null;
  if (ud && (isNaN(until) || ud < S.today)) return toast("The valid-until date can't be in the past.");
  const lv = linkVehicle(link), form = e.target;
  if (lv && lv !== normV(no) && form.dataset.warned !== lv + "|" + normV(no)) {
    form.dataset.warned = lv + "|" + normV(no);
    $("v-check").innerHTML = `<b style="color:var(--pending)">This link is for ${esc(spacedPlate(lv))}, not ${esc(no)}.</b> Check the truck, or tap Save vehicle again to save it anyway.`;
    return;
  }
  form.dataset.warned = "";
  const rest = S.vehicles.filter(x => normV(x.no) !== normV(no)); const old = S.vehicles.find(x => normV(x.no) === normV(no));
  // No new link typed: keep the vehicle's current link and its dates. A new link starts its 7 days (or valid-until) now.
  const rec = { no: old ? old.no : no, driver: driver || (old && old.driver) || "", driverPhone: dphone || (old && old.driverPhone) || "",
    link: link || (old && old.link) || "", addedAt: link || !old ? Date.now() : old.addedAt, by: link || !old ? S.me : old.by };
  const keepUntil = !link && old && old.until; if (until || keepUntil) rec.until = until || old.until;
  try { await saveVehicles([...rest, rec]);
    document.activeElement && document.activeElement.blur(); toast(!old ? "Vehicle " + no + " added" : link ? "Tracking link updated for " + no : "Vehicle " + no + " updated"); } catch(ex){}
});
document.addEventListener("click", async e => {
  const b = e.target.closest('[data-act="veh-edit"],[data-act="veh-del"],[data-act="veh-admin-edit"]'); if (!b) return;
  const x = S.vehicles.find(v => v.no === b.dataset.no); if (!x) return;
  if (b.dataset.act === "veh-admin-edit") return openVehEdit(x.no);
  if (b.dataset.act === "veh-edit") { $("v-no").value = x.no; $("v-driver").value = x.driver || ""; $("v-dphone").value = x.driverPhone || ""; $("v-link").value = ""; $("v-until").value = ""; $("v-check").textContent = ""; $("v-link").focus(); return; }
  if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "Tap again"; setTimeout(() => { if (b.isConnected){ b.dataset.armed = ""; b.textContent = "Remove"; } }, 4000); return; }
  try { await saveVehicles(S.vehicles.filter(v => v.no !== x.no)); toast("Removed " + x.no); } catch(ex){}
});

function render(){
  const all = known();
  S.all = all;
  const mine = S.mine = all.filter(sees);   // what this person's screens show (their areas)
  $("qn").textContent = $("qn2").textContent = mine.filter(o => o.status === "Pending").length || "";
  $("hn").textContent = mine.filter(o => o.status === "On hold").length || "";
  $("schn").textContent = mine.filter(o => o.status === "Scheduled").length || "";
  dealerOptions($("o-dealer"), true);
  renderAreaPick(); renderToday(mine); renderQueue(mine); renderHold(mine); renderSched(mine); renderOrders(mine); renderSummary(); renderDealers(); renderVehicles(); renderTeam(); renderReport(); renderBrief(); renderProducts(); layoutTabs();
}

/* ---------- New order / today ---------- */
function renderToday(all){
  const k = S.today;
  const today = all.filter(o => o.day === k);
  $("todayTitle").innerHTML = T("Today") + " · " + esc(fmtDay(k));
  const pend = today.filter(o => o.status === "Pending").length;
  const held = today.filter(o => o.status === "On hold").length, cxl = today.filter(o => o.status === "Cancelled").length;
  $("todayCount").textContent = today.length ? `${today.length} orders · ${pend} pending${held ? ` · ${held} on hold` : ""}${cxl ? ` · ${cxl} cancelled` : ""}` : "";
  $("todayList").innerHTML = today.length ? today.slice().reverse().map(o => `
    <div class="row" data-edit="${esc(o.id)}" style="cursor:pointer">${tok(o)}
      <div class="main"><b>${esc(o.party)}</b><div class="meta"><span>${fmtTime(o.orderAt)}</span>${o.dealer?`<span>${esc(o.dealer)}</span>`:""}<span>${o.bags} ${T("bags")}</span>${myAreas().length > 1 && areaOf(o) ? `<span>${esc(areaOf(o))}</span>` : ""}${o.createdBy ? `<span>${esc(nameOf(o.createdBy))}</span>` : ""}${o.queue ? `<span class="inl">${ordHTML(o.queue)} ${T("in line")}</span>` : ""}${etaSpan(o)}${o.status === "Cancelled" && o.cancelledBy ? `<span>cancelled by ${esc(nameOf(o.cancelledBy))}</span>` : ""}</div></div>
      ${o.status === "Pending" && isFac(o) ? `<span class="pill Factory">${T("Factory")}</span>` : pill(o.status)}</div>`).join("")
    : `<div class="empty"><b>No orders yet today</b>Orders you add appear here, numbered by order time.</div>`;
}

/* ---------- Queue ---------- */
// Edit sits next to the dealer's name on every card (2 Dec 2026)
const PEN = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>';
const editTop = o => S.canWrite ? `<button class="btn sm edtop" type="button" data-edit="${esc(o.id)}" aria-label="Edit order: ${esc(o.party)}">${PEN}<span>${T("Edit")}</span></button>` : "";
function qCard(o){
  const confirming = S.confirmId === o.id;
  return `<div class="qcard">
    <div class="qpos"><b>${o.queue}</b><span>${T("in line")}</span></div>
    <div class="qbody">
      <div class="top">${tok(o)}<b>${esc(o.party)}</b>${o.dealer?`<span class="pill" style="background:var(--surface-2);color:var(--muted)">${esc(o.dealer)}</span>`:""}${editTop(o)}</div>
      <div class="facts"><span><em>${o.bags}</em> ${T("bags")}</span><span>${esc(fmtItems(o))}</span>${o.location?`<span>${esc(o.location)}</span>`:""}${o.phone?`<span>${esc(o.phone)}</span>`:""}${plate(o.vehicle)}${o.driver || o.driverPhone ? `<span>${esc([o.driver, o.driverPhone].filter(Boolean).join(" · "))}</span>` : ""}${o.depot?`<span class="depot">${T("Depot")} <b>${esc(o.depot)}</b></span>`:""}</div>
      <div class="facts"><span>${T("Ordered")} ${esc(fmtDT(o.orderAt))}</span>${enteredBy(o)}<span class="wait">${T("Waiting")} ${waitTxt(Date.now() - (o.qAt ?? o.orderAt))}</span>${etaSpan(o)}</div>
      ${confirming ? `<div class="confirm"><label for="c-time" style="color:var(--done)">${T("Dispatched at")}</label><input type="datetime-local" id="c-time" value="${toLocalInput(Date.now())}"><button class="btn go sm" data-act="deliver-ok" data-id="${esc(o.id)}">Confirm dispatched</button><button class="btn sm" data-act="deliver-cancel">Back</button></div>`
      : `<div class="acts">
          <button class="btn go sm" data-act="deliver" data-id="${esc(o.id)}" ${S.canMark ? "" : `disabled title="${S.isViewer ? "View-only access" : "Only a Supervisor or the Admin marks orders dispatched"}"`}>Mark dispatched</button>
          ${S.canHold ? `<button class="btn sm" data-act="hold" data-id="${esc(o.id)}">Put on hold</button>` : ""}
          ${S.canHold ? `<button class="btn sm" data-act="to-factory" data-id="${esc(o.id)}">${T("Send from factory")}</button>` : ""}
          ${cxlBtn(o)}</div>`}
    </div></div>`;
}
function facCard(o){
  const confirming = S.confirmId === o.id;
  return `<div class="qcard fac">
    <div class="qpos"><b>${FACT_ICON}</b><span>${T("Factory")}</span></div>
    <div class="qbody">
      <div class="top">${tok(o)}<b>${esc(o.party)}</b>${o.dealer?`<span class="pill" style="background:var(--surface-2);color:var(--muted)">${esc(o.dealer)}</span>`:""}${editTop(o)}</div>
      <div class="facts"><span><em>${o.bags}</em> ${T("bags")}</span><span>${esc(fmtItems(o))}</span>${o.location?`<span>${esc(o.location)}</span>`:""}${o.phone?`<span>${esc(o.phone)}</span>`:""}${plate(o.vehicle)}${o.driver || o.driverPhone ? `<span>${esc([o.driver, o.driverPhone].filter(Boolean).join(" · "))}</span>` : ""}</div>
      <div class="facts"><span>${T("Ordered")} ${esc(fmtDT(o.orderAt))}</span>${enteredBy(o)}<span class="wait">${T("Waiting")} ${waitTxt(Date.now() - (o.qAt ?? o.orderAt))}</span></div>
      ${confirming ? `<div class="confirm"><label for="c-time" style="color:var(--done)">${T("Reached at")}</label><input type="datetime-local" id="c-time" value="${toLocalInput(Date.now())}"><button class="btn go sm" data-act="deliver-ok" data-id="${esc(o.id)}">Confirm dispatched</button><button class="btn sm" data-act="deliver-cancel">Back</button></div>`
      : `<div class="acts">
          <button class="btn go sm" data-act="deliver" data-id="${esc(o.id)}" ${S.canMark ? "" : `disabled title="${S.isViewer ? "View-only access" : "Only a Supervisor or the Admin marks orders dispatched"}"`}>Mark dispatched</button>
          ${S.canHold ? `<button class="btn sm" data-act="to-depot" data-id="${esc(o.id)}">${T("Back to depot queue")}</button>` : ""}
          ${S.canHold ? `<button class="btn sm" data-act="hold" data-id="${esc(o.id)}">Put on hold</button>` : ""}
          ${cxlBtn(o)}</div>`}
    </div></div>`;
}
const FACT_ICON = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M3 21V10l5 3V10l5 3V10l5 3V4h3v17z"/><path d="M7 17h2M12 17h2M17 17h1"/></svg>';
function renderQueue(all){
  const pend = all.filter(o => o.status === "Pending" && !isFac(o)), fac = all.filter(o => o.status === "Pending" && isFac(o));
  const ld = S.lastDisp && all.find(o => o.id === S.lastDisp && o.status === "Dispatched");
  $("dispNote").hidden = !ld;
  if (ld) $("dispNote").innerHTML = `<span>Dispatched: <b>${esc(ld.party)}</b>${ld.token ? ` (${esc(ofDay(ld))})` : ""}${ld.vehicle ? " · " + esc(ld.vehicle) : ""}</span>${waBtn(ld, "Send update on WhatsApp")}<button class="btn sm" type="button" data-act="dispnote-x" aria-label="Hide this note">Hide</button>`;
  $("queueNote").textContent = S.canWrite ? "" : "You have view-only access.";
  $("queueList").innerHTML = (pend.length ? byArea(pend, "in line", "Queue is clear", l => l.map(qCard).join(""))
    : `<div class="empty"><b>Queue is clear</b>No pending orders. New orders join the end of the line by order time.</div>`)
    + (fac.length ? `<div class="fachead"><h3>${T("Direct from factory")} <span class="n">${fac.length}</span></h3><p class="sub">${T("Not in the depot line and not taken from depot stock. Mark dispatched when the material reaches the site.")}</p></div>` + fac.map(facCard).join("") : "");
}

// Open orders with no area (entered before areas, or arriving from outside without one): shown only to the Admin (and anyone
// whose areas aren't set yet), who picks the area; the order then goes to that area's people.
function renderAreaPick(){
  const box = $("areaPick"); if (!box) return;
  const list = (S.mine || []).filter(o => !areaOf(o) && (o.status === "Pending" || o.status === "On hold" || o.status === "Scheduled"));
  box.hidden = !list.length; if (!list.length) { box.innerHTML = ""; return; }
  if (box.contains(document.activeElement) && document.activeElement.tagName === "SELECT") return;
  box.innerHTML = `<div class="panel pickarea"><h3>${T("Pick an area")} <span class="n">${list.length}</span></h3>
    <p class="sub">${T("These open orders have no dispatch area yet, so only you can see them. Pick one and the order goes to that area's people.")}</p>
    ${list.sort(byTime).map(o => `<div class="row">${tok(o)}<div class="main"><b>${esc(o.party)}</b><div class="meta">${o.dealer ? `<span>${esc(o.dealer)}</span>` : ""}<span>${o.bags} ${T("bags")}</span><span>${esc(fmtDT(o.orderAt))}</span>${o.location ? `<span>${esc(o.location)}</span>` : ""}${pill(o.status)}</div></div>
      ${S.canWrite ? areaSelect("pa-" + esc(o.id), "", "Pick area").replace('<select ', `<select data-pickarea="${esc(o.id)}" aria-label="Dispatch area for ${esc(o.party)}" `) : ""}</div>`).join("")}</div>`;
}
document.addEventListener("change", e => {
  const sel = e.target.closest("select[data-pickarea]"); if (!sel || !sel.value) return;
  const id = sel.dataset.pickarea, o = (S.all || []).find(x => x.id === id); if (!o) return;
  commit(updateDoc(fsDoc(fdb, "orders", id), { area: sel.value, ...stamp() }), [o.day], "Sent to " + sel.value + ".", id);
  sel.blur();
});

/* ---------- On hold: out of the queue; can't be dispatched until released ---------- */
const PAUSE = '<svg viewBox="0 0 24 24" width="30" height="30" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';
const holdLine = o => `On hold since ${esc(fmtDT(o.holdAt))}${o.holdBy ? " by " + esc(nameOf(o.holdBy)) : ""}${o.holdNote ? ` · Reason: <b>${esc(o.holdNote)}</b>` : ""}`;
function hCard(o){
  return `<div class="qcard held">
    <div class="qpos">${PAUSE}<span>${T("on hold")}</span></div>
    <div class="qbody">
      <div class="top">${tok(o)}<b>${esc(o.party)}</b>${o.dealer?`<span class="pill" style="background:var(--surface-2);color:var(--muted)">${esc(o.dealer)}</span>`:""}${editTop(o)}</div>
      <div class="facts"><span><em>${o.bags}</em> ${T("bags")}</span><span>${esc(fmtItems(o))}</span>${o.location?`<span>${esc(o.location)}</span>`:""}${o.phone?`<span>${esc(o.phone)}</span>`:""}${plate(o.vehicle)}${o.driver || o.driverPhone ? `<span>${esc([o.driver, o.driverPhone].filter(Boolean).join(" · "))}</span>` : ""}${o.depot?`<span class="depot">${T("Depot")} <b>${esc(o.depot)}</b></span>`:""}</div>
      <div class="facts"><span>${T("Ordered")} ${esc(fmtDT(o.orderAt))}</span>${enteredBy(o)}</div>
      <div class="facts"><span class="holdinfo">${holdLine(o)}</span></div>
      <div class="acts">${S.canHold ? `<button class="btn go sm" data-act="release" data-id="${esc(o.id)}">Release to queue</button>` : ""}
        ${cxlBtn(o)}</div>
    </div></div>`;
}
// Queue, On hold and Scheduled (3 Dec 2026): one headed section per area for anyone who looks after more than one area
// (the Admin sees all four); a single-area person just sees their list. `draw` turns one area's orders into cards.
function byArea(list, word, emptyWord, draw){
  const groups = AREAS.filter(a => myAreas().includes(a)).map(a => [a, list.filter(o => areaOf(o) === a)]);
  const noArea = list.filter(o => !areaOf(o)); if (noArea.length) groups.unshift(["", noArea]);
  const many = groups.length > 1;
  return groups.filter(([, l]) => l.length || many).map(([a, l]) => (many ? `<h3 class="dayhead areahead">${a ? esc(a) : T("No area yet")} <span class="hint">${l.length ? l.length + " " + t(word) + " · " + inr(bagsOf(l)) + " " + t("bags") : t(emptyWord)}</span></h3>` : "")
    + (l.length ? draw(l) : "")).join("");
}
function renderHold(all){
  const held = all.filter(o => o.status === "On hold");
  $("holdList").innerHTML = held.length ? byArea(held, "on hold", "Nothing on hold", l => l.map(hCard).join(""))
    : `<div class="empty"><b>Nothing on hold</b>Orders put on hold wait here. They can't be marked dispatched until they're released back to the queue.</div>`;
}
/* ---------- Scheduled (advance orders for a later day) ---------- */
const longDay = k => new Date(k + "T12:00:00").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
const relDay = k => k === S.today ? "Today" : k === dayKey(Date.parse(S.today + "T12:00:00") + 864e5) ? "Tomorrow" : "";
function sCard(o){
  return `<div class="qcard sched">
    <div class="qpos"><b>${esc(fmtDay(o.day).split(" ")[0])}</b><span>${esc(fmtDay(o.day).split(" ")[1] || "")}</span></div>
    <div class="qbody">
      <div class="top">${tok(o)}<b>${esc(o.party)}</b>${o.dealer?`<span class="pill" style="background:var(--surface-2);color:var(--muted)">${esc(o.dealer)}</span>`:""}${editTop(o)}</div>
      <div class="facts"><span><em>${o.bags}</em> ${T("bags")}</span><span>${esc(fmtItems(o))}</span>${o.location?`<span>${esc(o.location)}</span>`:""}${o.phone?`<span>${esc(o.phone)}</span>`:""}${plate(o.vehicle)}${o.driver || o.driverPhone ? `<span>${esc([o.driver, o.driverPhone].filter(Boolean).join(" · "))}</span>` : ""}${o.depot?`<span class="depot">${T("Depot")} <b>${esc(o.depot)}</b></span>`:""}</div>
      <div class="facts"><span>Booked ${esc(fmtDT(o.orderAt))}</span>${enteredBy(o)}<span class="schinfo">Goes into the queue on ${esc(longDay(o.day))}</span></div>
      <div class="acts">${S.canHold ? `<button class="btn sm" data-act="resched" data-id="${esc(o.id)}">Change date</button><button class="btn go sm" data-act="send-today" data-id="${esc(o.id)}">Send today</button>` : ""}
        ${cxlBtn(o)}</div>
    </div></div>`;
}
function renderSched(all){
  const list = all.filter(o => o.status === "Scheduled").sort(byTime);
  // within each area, by day as before
  const byDay = l => { const by = new Map(); for (const o of l) (by.get(o.day) || by.set(o.day, []).get(o.day)).push(o);
    return [...by.entries()].map(([k, d]) => `<h3 class="dayhead">${relDay(k) ? relDay(k) + " · " : ""}${esc(longDay(k))} <span class="hint">${d.length} order${d.length > 1 ? "s" : ""} · ${inr(bagsOf(d))} bags</span></h3>${d.map(sCard).join("")}`).join(""); };
  $("schedList").innerHTML = list.length ? byArea(list, "scheduled", "No advance orders", byDay)
    : `<div class="empty"><b>No advance orders</b>Orders booked for a later day wait here, then join the queue by themselves on their day.</div>`;
}
function openResched(id){
  const o = (S.all || []).find(x => x.id === id); if (!o) return;
  const maxDay = dayKey(Date.parse(S.today + "T12:00:00") + 90 * 864e5);
  $("sheetCard").innerHTML = `${sheetHead(o, T("Change date"))}
    <p class="sub" style="margin:0">Pick the day this order should go. It waits under Orders → Scheduled and joins the queue by itself at 6 am that day. Pick today to put it in today's queue now.</p>
    <form id="reschedForm" style="display:grid;gap:12px">
      <div class="fld"><label for="r-day">${T("Deliver on")}</label><input type="date" id="r-day" min="${S.today}" max="${maxDay}" value="${o.day >= S.today ? o.day : S.today}"></div>
      <div class="actions"><button class="btn primary" type="submit">Save date</button><button class="btn" type="button" data-act="close">Close</button></div>
    </form>`;
  $("sheet").hidden = false; $("sheet").dataset.id = id;
}
// Move an order to another day (or to today). Today = it joins today's line as from 6 am (straight away after 6 am).
function setDay(o, k){
  if (!o || !k) return;
  if (k < S.today) return toast("Pick today or a later date.");
  if (k === o.day && (o.status !== "Scheduled")) return toast(k === S.today ? "It's already in today's queue." : "It's already on that date.");
  const at = Date.parse(k + "T00:00:00");
  commit(updateDoc(fsDoc(fdb, "orders", o.id), { schedAt: at, day: k, ...stamp() }), [o.day, k],
    k !== S.today ? "Scheduled for " + longDay(k) + ". It joins the queue by itself at 6 am that day."
      : Date.now() < at + SCHED_START ? "It joins today's queue at 6 am." : "Sent to today's queue.", o.id);
}

function openHold(id){
  const o = (S.all || []).find(x => x.id === id); if (!o) return;
  $("sheetCard").innerHTML = `
    <div class="head"><div style="display:flex;gap:12px;align-items:center">${tok(o)}<div><h3>${T("Put on hold")}</h3><div class="hint">${esc(o.party)} · ${o.bags} bags · ${esc(fmtItems(o))}</div></div></div></div>
    <p class="sub" style="margin:0">The order leaves the queue and can't be marked dispatched until it's released. When released, it goes back to its place in line by its order time.</p>
    <form id="holdForm" style="display:grid;gap:12px">
      <div class="fld"><label for="h-note">${T("Reason (optional)")}</label><input id="h-note" maxlength="120" placeholder="e.g. payment pending, site not ready"></div>
      <div class="actions"><button class="btn primary" type="submit">Put on hold</button><button class="btn" type="button" data-act="close">Cancel</button></div>
    </form>`;
  $("sheet").hidden = false; $("sheet").dataset.id = id; setTimeout(() => $("h-note") && $("h-note").focus(), 50);
}

/* ---------- Cancel order (queue and hold cards): Admin, Supervisor and Dispatch, any order not yet dispatched ---------- */
const mineToday = o => o.createdBy === S.me && dayKey(o.orderAt) === S.today;
const cxlBtn = o => S.canWrite && ["Pending", "On hold", "Scheduled"].includes(o.status) && (S.canCancelAny || mineToday(o)) ? `<button class="btn sm danger" data-act="cancel" data-id="${esc(o.id)}">Cancel order</button>` : "";
const sheetHead = (o, title) => `<div class="head"><div style="display:flex;gap:12px;align-items:center">${tok(o)}<div><h3>${title}</h3><div class="hint">${esc(o.party)} · ${o.bags} bags · ${esc(fmtItems(o))}</div></div></div></div>`;
function openCancel(id){
  const o = (S.all || []).find(x => x.id === id); if (!o) return;
  $("sheetCard").innerHTML = `${sheetHead(o, T("Cancel this order?"))}
    <p class="sub" style="margin:0">It leaves the queue but stays in the records, the Summary and Excel as <b>Cancelled</b>. If it was a mistake, open the order and set <b>Mark as</b> back.</p>
    <form id="cancelForm" style="display:grid;gap:12px">
      <div class="fld"><label for="cx-note">${T("Reason (optional)")}</label><input id="cx-note" maxlength="120" placeholder="e.g. customer called it off"></div>
      <div class="actions"><button class="btn danger" type="submit">Cancel order</button><button class="btn" type="button" data-act="close">Keep order</button></div>
    </form>`;
  $("sheet").hidden = false; $("sheet").dataset.id = id; setTimeout(() => $("cx-note") && $("cx-note").focus(), 50);
}

/* ---------- Mark dispatched without a vehicle number: ask for it (the database also refuses a dispatch without one) ---------- */
const hasVehicle = o => normV(o && o.vehicle).length > 0;
const hasDepot = o => DISP_FROM.includes(o && o.depot);
const hasPhone = o => String((o && o.phone) || "").replace(/\D/g, "").length >= 10;
// The time box shows minutes only: a dispatch in the same minute as the order counts from the order time (or now).
const dispTime = (t, o) => t < o.orderAt && o.orderAt - t < 60000 ? Math.max(o.orderAt, Math.min(Date.now(), t + 59999)) : t;
function openDispatch(id){
  const o = (S.all || []).find(x => x.id === id); if (!o) return;
  S.confirmId = null;
  const needV = !hasVehicle(o), needD = !hasDepot(o), needP = !hasPhone(o);
  const miss = [needP && "phone number", needV && "vehicle number", needD && "dispatch depot"].filter(Boolean), many = miss.length > 1;
  const what = miss.length > 2 ? miss.slice(0, -1).join(", ") + " or " + miss[miss.length - 1] : miss.join(" or ");
  const title = many ? "Details needed before dispatch" : needP ? "Phone number needed" : needV ? "Vehicle number needed" : "Dispatch depot needed";
  $("sheetCard").innerHTML = `${sheetHead(o, T(title))}
    <p class="sub" style="margin:0">This order has no ${what}. Fill ${many ? "them" : "it"} in to mark the order dispatched. Without ${many ? "them" : "it"}, the order stays in the queue.</p>
    <form class="grid" id="dispForm" novalidate>
      ${needP ? `<div class="fld wide"><label for="dp-phone">${T("Phone")} <span class="req">*</span></label><input id="dp-phone" inputmode="tel" autocomplete="off" placeholder="98xxxxxxxx" value="${esc(o.phone)}"></div>` : ""}
      ${needV ? `<div class="fld combo"><label for="dp-vehicle">${T("Vehicle no.")} <span class="req">*</span></label><input id="dp-vehicle" data-kind="vehicle" role="combobox" aria-expanded="false" aria-controls="dp-vehicle-list" autocomplete="off" style="text-transform:uppercase" placeholder="e.g. UK07CD2280"><div class="combo-list" id="dp-vehicle-list" role="listbox" hidden></div></div>
      <div class="fld"><label for="dp-driver">${T("Driver")}</label><input id="dp-driver" value="${esc(o.driver)}"></div>
      <div class="fld"><label for="dp-driverPhone">${T("Driver's phone")}</label><input id="dp-driverPhone" inputmode="tel" value="${esc(o.driverPhone)}"></div>` : ""}
      ${needD ? `<div class="fld"><label for="dp-depot">${T("Dispatch depot")} <span class="req">*</span></label>${depotSelect("dp-depot", "", areaOf(o))}</div>` : ""}
      <div class="fld"><label for="dp-time">${T("Dispatched at")}</label><input type="datetime-local" id="dp-time" value="${toLocalInput(Date.now())}"></div>
      <div class="actions wide fld"><button class="btn go" type="submit">Confirm dispatched</button><button class="btn" type="button" data-act="close">Not now</button></div>
    </form>`;
  $("sheet").hidden = false; $("sheet").dataset.id = id; render(); setTimeout(() => { const f = $("dp-phone") || $("dp-vehicle") || $("dp-depot"); if (f) f.focus(); }, 50);
}
// Pasting a link: show which truck it is for, and fill in the vehicle number if it's empty.
document.addEventListener("input", e => {
  if (e.target.id !== "v-link" && e.target.id !== "v-no") return;
  const lv = linkVehicle($("v-link").value.trim()), no = $("v-no").value.trim(), c = $("v-check"); if (!c) return;
  if (e.target.id === "v-link" && lv && !normV(no)) $("v-no").value = spacedPlate(lv);
  c.textContent = lv ? `This link is for ${spacedPlate(lv)}.` : "";
});
document.addEventListener("change", e => { if (e.target.id === "dp-depot") e.target.classList.remove("bad"); });
document.addEventListener("input", e => { if (e.target.id === "dp-phone") e.target.classList.remove("bad"); });
// Typing a vehicle number that is saved under Settings → Vehicles fills in its driver and driver's phone (if empty).
function fillDriver(inp){
  const m = /^(f|e|dp)-vehicle$/.exec(inp.id || ""); if (!m) return;
  inp.classList.remove("bad");
  const x = isSelf(inp.value) ? null : vehicleOf(inp.value), p = m[1] + "-"; if (!x) return;
  if (x.driver && $(p + "driver") && !$(p + "driver").value.trim()) $(p + "driver").value = x.driver;
  if (x.driverPhone && $(p + "driverPhone") && !$(p + "driverPhone").value.trim()) $(p + "driverPhone").value = x.driverPhone;
}
document.addEventListener("input", e => fillDriver(e.target));

/* ---------- All orders ---------- */
function daysBetween(from, to){ const out = []; let t = Date.parse(from + "T00:00:00"); const end = Date.parse(to + "T00:00:00"); while (t <= end && out.length < 400){ out.push(dayKey(t)); t += 864e5; } return out; }
function rangeCovered(from, to){
  if (!from || !to || from > to) return true;
  const r = S.range;
  return daysBetween(from, to).every(d => S.liveDays.has(d) || (r.from && d >= r.from && d <= r.to));
}
function filtered(all, anyStatus){
  const dp = $("o-depot").value;
  const from = $("o-from").value, to = $("o-to").value, dl = $("o-dealer").value, st = anyStatus ? "" : $("o-status").value, q = $("o-q").value.trim().toLowerCase(), qd = q.replace(/\D/g, "");
  return all.filter(o => (!from || o.day >= from) && (!to || o.day <= to) && (dl === "*" || (o.dealer||"") === dl) && (dp === "*" || (o.depot || "-") === dp) && (!st || o.status === st)
    && (!q || (o.party||"").toLowerCase().includes(q) || (o.location||"").toLowerCase().includes(q) || (qd.length >= 3 && (o.phone||"").replace(/\D/g, "").includes(qd))));
}
function renderOrders(all){
  const from = $("o-from").value, to = $("o-to").value, st = $("o-status").value;
  const openOnly = st === "Pending" || st === "On hold" || st === "Scheduled";   // every open order is always on screen: no loading needed
  const lb = $("ordersLoad");
  if (!openOnly && !rangeCovered(from, to)) {
    const n = daysBetween(from, to).length;
    lb.hidden = false;
    lb.innerHTML = `<span>Orders for ${esc(fmtDay(from))} to ${esc(fmtDay(to))} aren't loaded yet. Loading ${n} day${n>1?"s":""} uses database reads, so it only happens when you ask.</span><button class="btn primary sm" type="button" data-act="load-range">Load these dates</button>`;
  } else if (!openOnly && S.range.at && S.range.from <= from && S.range.to >= to && daysBetween(from, to).some(d => !S.liveDays.has(d))) {
    lb.hidden = false;
    lb.innerHTML = `<span>Older orders loaded at ${fmtTime(S.range.at)}. Changes made by others since then won't show until you reload.</span><button class="btn sm" type="button" data-act="load-range">Reload</button>`;
  } else lb.hidden = true;
  // the count cards: these dates (dealer and search applied, any status); Pending now and On hold cover all dates
  const covered = rangeCovered(from, to), base = filtered(all, true), dl = $("o-dealer").value;
  const q = $("o-q").value.trim().toLowerCase(), qd = q.replace(/\D/g, "");
  const dp = $("o-depot").value;
  const match = o => (dl === "*" || (o.dealer||"") === dl) && (dp === "*" || (o.depot || "-") === dp) && (!q || (o.party||"").toLowerCase().includes(q) || (o.location||"").toLowerCase().includes(q) || (qd.length >= 3 && (o.phone||"").replace(/\D/g, "").includes(qd)));
  const done = base.filter(o => o.status === "Dispatched"), cx = base.filter(o => o.status === "Cancelled"), timed = done.filter(o => o.taken != null && !isSelf(o.vehicle));
  $("okpis").innerHTML = kpiHTML({ n: covered ? base.length : null, pend: all.filter(o => o.status === "Pending" && match(o)), held: all.filter(o => o.status === "On hold" && match(o)), sched: all.filter(o => o.status === "Scheduled" && match(o)),
    disp: covered ? done.length : null, cx: covered ? cx.length : null, cbags: covered ? bagsOf(cx) : null,
    bags: covered ? bagsOf(base.filter(o => o.status !== "Cancelled")) : null, dbags: covered ? bagsOf(done) : null,
    avg: covered && timed.length ? timed.reduce((s, o) => s + o.taken, 0) / timed.length : null,
    period: T("these dates"), active: { "": "orders", Pending: "pending", "On hold": "hold", Scheduled: "sched", Dispatched: "dispatched", Cancelled: "cancelled" }[st] }, "list");
  const rows = filtered(all).slice().reverse();
  const bags = rows.filter(o=>o.status!=="Cancelled").reduce((s,o)=>s+(+o.bags||0),0);
  const cbags = rows.filter(o=>o.status==="Cancelled").reduce((s,o)=>s+(+o.bags||0),0);
  $("ordersCount").textContent = !rows.length ? "" : st === "Cancelled" ? `${rows.length} orders · ${inr(cbags)} bags cancelled`
    : `${rows.length} orders · ${inr(bags)} bags (≈ ${tonnes(bags)} t)`;
  $("ordersBody").innerHTML = rows.length ? rows.map(o => `<tr class="click" data-edit="${esc(o.id)}">
    <td>${tok(o)}</td><td class="num">${o.queue ? ordHTML(o.queue) : "–"}${etaFor(o) ? `<div class="eta small">~${esc(etaWhen(etaFor(o)))}</div>` : ""}</td><td>${esc(fmtDT(o.orderAt))}</td><td>${esc(nameOf(o.createdBy))}</td><td>${esc(o.dealer)}</td><td class="wrapc">${esc(o.party)}</td><td class="wrapc">${esc(o.location)}</td>
    <td class="wrapc">${esc(fmtItems(o))}</td><td class="num">${o.bags}</td><td>${plate(o.vehicle)}</td><td>${esc(o.driver)}</td><td>${esc(o.depot || "")}${!o.depot && areaOf(o) ? `<div class="hint">${esc(areaOf(o))}</div>` : ""}</td><td>${pill(o.status)}${o.status === "Cancelled" && o.cancelledBy ? `<div class="hint nowrap">by ${esc(nameOf(o.cancelledBy))}</div>` : ""}</td>
    <td>${esc(fmtDT(o.executedAt))}</td><td class="num">${hm(o.taken)}</td></tr>`).join("")
    : `<tr><td colspan="15"><div class="empty" style="border:0"><b>No orders match</b>Change the dates or filters${rangeCovered(from, to) ? "" : ", or tap Load these dates"}.</div></td></tr>`;
}
async function loadRange(){
  const from = $("o-from").value, to = $("o-to").value;
  if (!from || !to || from > to) return toast("Pick a From date on or before the To date.");
  if (daysBetween(from, to).length > 366) return toast("Pick up to one year at a time.");
  const lb = $("ordersLoad"); lb.innerHTML = "<span>Loading…</span>";
  try {
    const snap = await getDocs(query(fsCollection(fdb, "orders"), where("day", ">=", from), where("day", "<=", to)));
    S.range = { from, to, map: new Map(snap.docs.map(d => [d.id, { id: d.id, ...d.data() }])), at: Date.now() };
    render();
  } catch(e){ toast(failMsg(e)); render(); }
}

/* ---------- count cards (Summary and All orders) ---------- */
const bagsOf = l => l.reduce((s, o) => s + (+o.bags || 0), 0);
function kpiHTML(c, scope){
  const on = k => c.active === k ? " on" : "", v = x => x == null ? "–" : inr(x);
  const B = (k, cls, inner) => `<button type="button" class="kpi go${cls}${on(k)}" data-act="kpi" data-kpi="${k}"${scope ? ` data-scope="${scope}"` : ""}>${inner}</button>`;
  return B("orders", "", `<span>${T("Orders")}</span><b>${v(c.n)}</b><small>${c.period}</small>`)
    + B("pending", " hot", `<span>${T("Pending now")}</span><b>${c.pend.length}</b><small>${T("all dates")} · ${inr(bagsOf(c.pend))} ${T("bags")}</small>`)
    + B("hold", " held", `<span>${T("On hold")}</span><b>${c.held.length}</b><small>${T("all dates")} · ${inr(bagsOf(c.held))} ${T("bags")}</small>`)
    + B("sched", " sch", `<span>${T("Scheduled")}</span><b>${c.sched.length}</b><small>${T("coming days")} · ${inr(bagsOf(c.sched))} ${T("bags")}</small>`)
    + B("dispatched", "", `<span>${T("Dispatched")}</span><b>${v(c.disp)}</b><small>${c.period}</small>`)
    + B("cancelled", " cxl", `<span>${T("Cancelled")}</span><b>${v(c.cx)}</b><small>${c.period}${c.cbags != null ? ` · ${inr(c.cbags)} ${T("bags")}` : ""}</small>`)
    // Bags, one ordinary-size card no taller than the others: ordered (every order except cancelled) above dispatched;
    // the tonnes are in the card's tooltip
    + `<div class="kpi bags2"${c.bags != null ? ` title="${inr(c.bags)} bags ordered (${tonnes(c.bags)} t) · ${inr(c.dbags || 0)} bags dispatched (${tonnes(c.dbags || 0)} t)"` : ""}><span>${T("Bags")}</span>
        <div class="brow"><b>${v(c.bags)}</b><small>${T("ordered")}</small></div>
        <div class="brow"><b>${v(c.dbags)}</b><small>${T("dispatched")}</small></div></div>`
    + `<div class="kpi"><span>${T("Avg time taken")}</span><b>${c.avg != null ? hm(c.avg) : "–"}</b><small>${T("order → dispatch")}</small></div>`;
}

/* ---------- Summary ---------- */
function sumRow(label, a, cls, withLast, attr){
  const avg = a.tn ? a.tsum / a.tn : null;
  return `<tr class="${cls||""}${attr ? " click" : ""}" ${attr || ""}><td>${label}</td><td class="num">${a.n}</td><td class="num ${a.Pending?"red":""}">${a.Pending}</td><td class="num ${a.Hold?"held":""}">${a.Hold || 0}</td><td class="num">${a.Dispatched}</td><td class="num">${a.Cancelled}</td><td class="num">${inr(a.bags)}</td><td class="num">${inr(a.pbags)}</td><td class="num">${hm(avg)}</td>${withLast?`<td>${esc(fmtDT(a.last))}</td>`:""}</tr>`;
}
function daySumFor(k){
  if (S.liveDays.has(k)) return daySummary(k, [...S.live.values()].filter(o => (o.day || dayKey(o.orderAt)) === k).map(norm));
  return S.sums.get(k) || null;
}
async function loadSums(month, force){
  if (!fdb || !month) return;
  if (!force && S.sumAt[month] && Date.now() - S.sumAt[month] < 5 * 60e3) return;
  S.sumAt[month] = Date.now();
  try {
    const snap = await getDocs(query(fsCollection(fdb, "daysum"), where("day", ">=", month + "-01"), where("day", "<=", month + "-31")));
    for (const d of snap.docs) S.sums.set(d.id, d.data());
  } catch(e){ S.sumAt[month] = 0; toast(failMsg(e)); }
  renderSummary();
}
function renderSummary(){
  const m = $("s-month").value; if (!m) return;
  const [y, mo] = m.split("-").map(Number); const ndays = new Date(y, mo, 0).getDate();
  const total = emptyAgg(), dealers = new Map(), depots = new Map(), rows = [];
  // someone who looks after some areas only: the day's totals of those areas (days saved before 3 Dec 2026 have no split
  // until the Admin recalculates the month)
  let unsplit = 0;
  const forMe = s => { if (!s || !scoped()) return s; if (!Array.isArray(s.areas)) { if (s.total && s.total.n) unsplit++; return null; }
    const parts = s.areas.filter(x => myAreas().includes(x.area)); const tot = emptyAgg(); for (const x of parts) addAgg(tot, x.total);
    return { total: tot, dealers: parts.flatMap(x => x.dealers || []), depots: parts.flatMap(x => x.depots || []) }; };
  for (let d = 1; d <= ndays; d++){
    const k = m + "-" + pad(d); const s = forMe(daySumFor(k));
    const a = s ? s.total : emptyAgg(); rows.push([k, a]); addAgg(total, a);
    if (s) for (const r of s.dealers || []) addAgg(dealers.get(r.dealer) || dealers.set(r.dealer, emptyAgg()).get(r.dealer), r);
    if (s) for (const r of s.depots || []) addAgg(depots.get(r.depot) || depots.set(r.depot, emptyAgg()).get(r.depot), r);
  }
  const avg = total.tn ? total.tsum / total.tn : null;
  const now = S.mine || [], pendNow = now.filter(o => o.status === "Pending"), heldNow = now.filter(o => o.status === "On hold");
  $("kpis").innerHTML = kpiHTML({ n: total.n, pend: pendNow, held: heldNow, sched: now.filter(o => o.status === "Scheduled"), disp: total.Dispatched, cx: total.Cancelled, cbags: total.cbags || 0,
    bags: total.bags, dbags: Math.max(0, total.bags - total.pbags - (total.hbags || 0)), avg, period: T("this month") });   // received = dispatched + pending (incl. scheduled) + on hold
  renderEtaBox();
  const names = S.dealers.map(d => d.name).filter(Boolean);
  const extra = [...dealers.keys()].filter(d => d && !names.includes(d));
  let h = sumRow("<b>All orders</b>", total, "tot", true);
  for (const n of [...names, ...extra]){ const a = dealers.get(n) || emptyAgg(); h += sumRow(esc(n) + (extra.includes(n)?' <span class="hint">(not in list)</span>':""), a, a.n?"":"dim", true, `data-xl-dealer="${esc(n)}"`); }
  const noD = dealers.get(""); if (noD && noD.n) h += sumRow("Older orders without a dealer", noD, "", true);
  $("dealerBody").innerHTML = h;
  let ph = sumRow("<b>All orders</b>", total, "tot", false);
  for (const d of DEPOTS.filter(x => myAreas().includes(depotArea(x)) || depots.has(x))){ const a = depots.get(d) || emptyAgg(); ph += sumRow(esc(d), a, a.n ? "" : "dim", false, `data-xl-depot="${esc(d)}"`); }
  { const a = depots.get(FACTORY); if (a && a.n) ph += sumRow(esc(FACTORY) + ' <span class="hint">direct</span>', a, "", false, `data-xl-depot="${esc(FACTORY)}"`); }
  const noDep = depots.get(""); if (noDep && noDep.n) ph += sumRow(`<span class="hint">No depot yet</span>`, noDep, "", false, `data-xl-depot="-"`);
  $("depotBody").innerHTML = ph;
  let dh = sumRow("<b>Month total</b>", total, "tot", false);
  for (const [k, a] of rows) dh += sumRow(fmtDay(k), a, a.n?"":"dim", false, `data-xl-day="${k}"`);
  $("dayBody").innerHTML = dh;
  const anyOld = S.isAdmin && [...S.sums.entries()].some(([k, x]) => k.startsWith(m) && x && x.total && x.total.n && !Array.isArray(x.areas));
  $("sumNote").textContent = (S.sumAt[m] ? `Today and days with pending orders update live. Other days' totals were loaded at ${fmtTime(S.sumAt[m])}.` : "Loading totals…")
    + (unsplit ? ` ${unsplit} earlier day${unsplit > 1 ? "s aren't" : " isn't"} split by area yet, so ${unsplit > 1 ? "they're" : "it's"} left out here; the Admin can tap Recalculate month.` : "")
    + (anyOld ? " Some days of this month were saved before areas: tap Recalculate month once so everyone's Summary shows them by area." : "");
  $("sumRecalc").hidden = !S.isAdmin; $("sumMaster").hidden = !S.isAdmin; $("sumRefresh").hidden = !S.canRefresh;
}
async function recalcMonth(){
  const m = $("s-month").value; if (!m || !S.isAdmin) return;
  const btn = $("sumRecalc"); btn.disabled = true; btn.textContent = "Recalculating…";
  try {
    const snap = await getDocs(query(fsCollection(fdb, "orders"), where("day", ">=", m + "-01"), where("day", "<=", m + "-31")));
    const by = {}; for (const d of snap.docs){ const o = norm({ id: d.id, ...d.data() }); (by[o.day] ||= []).push(o); }
    const days = new Set([...Object.keys(by), ...[...S.sums.keys()].filter(k => k.startsWith(m))]);
    const ops = [];
    for (const k of days){ const s = daySummary(k, by[k] || []); S.sums.set(k, s); ops.push(["set", fsDoc(fdb, "daysum", k), s]); }
    await writeAll(ops); S.sumAt[m] = Date.now(); toast("Month totals recalculated");
    if (!DEMO.on) try { localStorage.removeItem("dhs.eta"); } catch(e){} S.eta = null; loadEta();   // the estimate learns from the rebuilt days straight away
  } catch(e){ toast(failMsg(e)); }
  btn.disabled = false; btn.textContent = "Recalculate month"; renderSummary();
}

/* ---------- Excel files (same columns as the weekly email, so the master Excel can combine them) ---------- */
const isoDT = ms => ms == null ? "" : dayKey(ms) + " " + fmtTime(ms);
const monthEnd = m => { const [y, mo] = m.split("-").map(Number); return m + "-" + pad(new Date(y, mo, 0).getDate()); };
function excelRowAll(o){
  return { "Order ID": o.id, "Date": o.day, "Order of the Day": o.token ?? "", "Order Date & Time": isoDT(o.orderAt), "Scheduled For": o.schedAt != null && dayKey(o.schedAt) > dayKey(o.orderAt) ? o.day : "", "Dealer": o.dealer || "", "Party": o.party || "",
    "Phone": o.phone || "", "Location": o.location || "", "Products": fmtItems(o), "Total Bags": +o.bags || 0, "Vehicle": o.vehicle || "", "Driver": o.driver || "", "Dispatch Depot": o.depot || "",
    "Status": o.status, "Hold / Cancel Reason": o.status === "On hold" ? (o.holdNote || "") : o.status === "Cancelled" ? (o.cancelNote || "") : "",
    "Cancelled By": o.status === "Cancelled" && o.cancelledBy ? nameOf(o.cancelledBy) : "", "Cancelled At": o.status === "Cancelled" ? isoDT(o.cancelledAt) : "", "Dispatched Date & Time": isoDT(o.executedAt), "Time Taken (h:mm)": hm(o.taken), "Time Taken (minutes)": o.taken != null ? Math.round(o.taken / 60000) : "",
    "Remarks": o.remarks || "", "Entered by": nameOf(o.createdBy), "Last Changed By": o.updatedBy ? nameOf(o.updatedBy) : "", "Last Changed At": isoDT(o.updatedAt),
    "Dispatch Area": areaOf(o) };   // last, like the emailed files, so older files still line up in the master file
}
// Time taken (per order and the averages) goes only into the Admin's Excel files.
function excelRow(o){
  const r = excelRowAll(o);
  if (!S.canExcelTime) { delete r["Time Taken (h:mm)"]; delete r["Time Taken (minutes)"]; }
  return r;
}
async function fetchOrders(from, to){
  const snap = await getDocs(query(fsCollection(fdb, "orders"), where("day", ">=", from), where("day", "<=", to)));
  const list = snap.docs.map(d => norm({ id: d.id, ...d.data() })).sort(byTime);
  const per = {}; for (const o of list){ per[o.day] = (per[o.day]||0) + 1; o.token = per[o.day]; }
  return list;
}
function summaryAoa(title, from, to, list){
  const withTime = S.canExcelTime;   // the average time column: the Admin's files (and staff's, if the Admin switches it on)
  const head = (first) => [first, "Orders", "Pending", "On hold", "Dispatched", "Cancelled", "Bags", "Pending bags", "Cancelled bags", ...(withTime ? ["Avg time (h:mm)"] : [])];
  const line = (label, a) => [label, a.n, a.Pending, a.Hold, a.Dispatched, a.Cancelled, a.bags, a.pbags, a.cbags, ...(withTime ? [a.tn ? hm(a.tsum / a.tn) : ""] : [])];
  const by = (key) => { const g = new Map(); for (const o of list){ const k = key(o); if (!g.has(k)) g.set(k, []); g.get(k).push(o); } return [...g.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]))); };
  const total = aggOf(list);
  return [["DHS Logistics: " + title], ["From", from, "To", to], ["Downloaded", isoDT(Date.now())], [],
    ["By dealer"], head("Dealer"), ...by(o => o.dealer || "(no dealer)").map(([k, l]) => line(k, aggOf(l))), line("Total", total), [],
    ["By day"], head("Date"), ...by(o => o.day).map(([k, l]) => line(k, aggOf(l))), line("Total", total)];
}
function saveWorkbook(fname, rows, aoa){
  if (!window.XLSX) return toast("The Excel tool didn't load. Check your internet and reload the page.");
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [excelRow(norm({ id: "", orderAt: Date.now(), bags: 0 }))].map(r => Object.fromEntries(Object.keys(r).map(k => [k, ""]))));
  ws["!cols"] = Object.keys(excelRow(norm({ id: "", orderAt: Date.now(), bags: 0 }))).map(k => ({ wch: Math.max(10, k.length + 2) }));
  XLSX.utils.book_append_sheet(wb, ws, "Orders");
  if (aoa) { const s2 = XLSX.utils.aoa_to_sheet(aoa); s2["!cols"] = [{ wch: 26 }, ...Array(7).fill({ wch: 13 })]; XLSX.utils.book_append_sheet(wb, s2, "Summary"); }
  downloadFile(fname, new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" })), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
}
async function exportOrders({ from, to, dealer, depot, fname, title }){
  if (!fdb) return;
  try {
    let list = await fetchOrders(from, to);
    if (dealer) list = list.filter(o => (o.dealer || "") === dealer);
    if (depot) list = list.filter(o => (o.depot || "-") === depot);
    list = list.filter(sees);   // only this person's areas
    saveWorkbook(fname, list.map(excelRow), summaryAoa(title, from, to, list));
    return list.length;
  } catch(e){ toast(failMsg(e)); return null; }
}
const slug = t => String(t).replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
function openExport({ dealer, day, depot }){
  const m = $("s-month").value;
  const from = day || (m + "-01"), to = day || (monthEnd(m) < S.today ? monthEnd(m) : S.today);
  const depName = depot === "-" ? "No depot yet" : depot ? depot + " depot" : "";
  const title = dealer ? dealer : depot ? depName : "Orders of " + fmtDay(day);
  $("sheetCard").innerHTML = `
    <div><h3>${T("Download Excel")}: ${esc(dealer || depName || fmtDay(day))}</h3><p class="sub">${dealer ? "This dealer's orders and totals" : depot ? "This depot's orders and totals" : "Every order and the totals"} for the dates you pick. The file has an <b>Orders</b> sheet and a <b>Summary</b> sheet.</p></div>
    <form class="grid" id="xlForm" data-dealer="${esc(dealer || "")}" data-depot="${esc(depot || "")}" data-title="${esc(title)}">
      <div class="fld"><label for="x-from">${T("From")}</label><input type="date" id="x-from" required value="${from}"></div>
      <div class="fld"><label for="x-to">${T("To")}</label><input type="date" id="x-to" required value="${to}"></div>
      <p class="hint wide" id="x-note"></p>
      <div class="actions wide fld"><button class="btn primary" type="submit" id="x-go">Download Excel</button><button class="btn" type="button" data-act="close">Close</button></div>
    </form>`;
  $("sheet").hidden = false; $("sheet").dataset.id = ""; xlNote();
}
function xlNote(){ const f = $("x-from"), t = $("x-to"); if (!f || !t || !f.value || !t.value) return; const n = f.value <= t.value ? daysBetween(f.value, t.value).length : 0;
  $("x-note").textContent = n ? `${n} day${n > 1 ? "s" : ""} selected. Loading them uses database reads (about 100 per busy day), only when you tap Download.` : "Pick a From date on or before the To date."; }
document.addEventListener("input", e => { if (e.target.id === "x-from" || e.target.id === "x-to") xlNote(); });
document.addEventListener("click", e => {
  const r = e.target.closest("[data-xl-dealer],[data-xl-day],[data-xl-depot]"); if (!r) return;
  openExport(r.dataset.xlDealer != null ? { dealer: r.dataset.xlDealer } : r.dataset.xlDepot != null ? { depot: r.dataset.xlDepot } : { day: r.dataset.xlDay });
});
document.addEventListener("submit", async e => {
  if (e.target.id !== "xlForm") return; e.preventDefault();
  const from = $("x-from").value, to = $("x-to").value, dealer = e.target.dataset.dealer || null, depot = e.target.dataset.depot || null, title = e.target.dataset.title;
  if (!from || !to || from > to) return toast("Pick a From date on or before the To date.");
  if (daysBetween(from, to).length > 366) return toast("Pick up to one year at a time.");
  const btn = $("x-go"); btn.disabled = true; btn.textContent = "Preparing…";
  const fname = dealer ? `DHS_${slug(dealer)}_${from}_to_${to}.xlsx` : depot ? `DHS_Depot_${slug(depot === "-" ? "none" : depot)}_${from}_to_${to}.xlsx` : (from === to ? `DHS_Orders_${from}.xlsx` : `DHS_Orders_${from}_to_${to}.xlsx`);
  const n = await exportOrders({ from, to, dealer, depot, fname, title });
  btn.disabled = false; btn.textContent = "Download Excel";
  if (n != null) { closeSheet(); toast(n ? `Excel ready: ${n} order${n > 1 ? "s" : ""}` : "No orders in those dates. The file is empty."); }
});
$("sumMaster").addEventListener("click", async () => {
  const m = $("s-month").value; if (!m || !S.isAdmin) return;
  const b = $("sumMaster"); b.disabled = true; b.textContent = "Preparing…";
  const n = await exportOrders({ from: m + "-01", to: monthEnd(m), dealer: null, fname: `DHS_Master_${m}.xlsx`, title: "Master file " + m });
  b.disabled = false; b.textContent = "Download master file";
  if (n != null) toast(`Master file ready: ${n} orders`);
});

/* ---------- report emails: schedule + recipients (Admin) ---------- */
const PY_DAYS = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];   // same order as the email job
const REP_DEFAULT = { weekly: { on: true, day: 5, time: "21:00", recipients: [] }, monthly: { on: true, day: 1, time: "09:00", recipients: [] },
  daily: { on: true, time: "21:00", recipients: [] } };
const REP_LABEL = { weekly: "Weekly report", monthly: "Monthly master file", daily: "Daily contact list" };
const repOf = kind => repSettings()[{ weekly: "w", monthly: "m", daily: "d" }[kind]];
function repSettings(){
  const r = S.report || {};
  const w = { ...REP_DEFAULT.weekly, ...(r.weekly || {}) }, m = { ...REP_DEFAULT.monthly, ...(r.monthly || {}) };
  if (!(r.weekly && r.weekly.recipients && r.weekly.recipients.length) && Array.isArray(r.recipients)) w.recipients = r.recipients;
  const d = { ...REP_DEFAULT.daily, ...(r.daily || {}) };
  for (const x of [w, m, d]) x.recipients = Array.isArray(x.recipients) ? x.recipients : [];
  return { w, m, d };
}
const time12 = t => { const [h, mi] = t.split(":").map(Number); return ((h % 12) || 12) + ":" + pad(mi) + (h < 12 ? " am" : " pm"); };
const ordinal = n => n + ordSuffix(n);
function nextWeekly(w){ const [h, mi] = w.time.split(":").map(Number); const d = new Date(); d.setHours(h, mi, 0, 0);
  const jsDay = (w.day + 1) % 7; d.setDate(d.getDate() + ((jsDay - d.getDay() + 7) % 7)); if (d <= new Date()) d.setDate(d.getDate() + 7); return d.getTime(); }
function nextDaily(x){ const [h, mi] = x.time.split(":").map(Number); const d = new Date(); d.setHours(h, mi, 0, 0); if (d <= new Date()) d.setDate(d.getDate() + 1); return d.getTime(); }
function nextMonthly(m){ const [h, mi] = m.time.split(":").map(Number); const d = new Date(); d.setDate(m.day); d.setHours(h, mi, 0, 0);
  if (d <= new Date()) d.setMonth(d.getMonth() + 1); return d.getTime(); }
const fmtNext = ms => { const d = new Date(ms); return PY_DAYS[(d.getDay() + 6) % 7].slice(0, 3) + " " + d.getDate() + " " + MON[d.getMonth()] + ", " + time12(pad(d.getHours()) + ":" + pad(d.getMinutes())); };
function repCard(kind, x, r){
  const times = Array.from({ length: 48 }, (_, i) => pad(Math.floor(i / 2)) + ":" + (i % 2 ? "30" : "00"));
  const daySel = kind === "daily" ? `<div class="fld"><label>${T("Day")}</label><div class="repevery">Every day</div></div>`
    : kind === "weekly"
    ? `<div class="fld"><label for="rd-${kind}">${T("Day")}</label><select id="rd-${kind}" data-rep-day="${kind}">${PY_DAYS.map((n, i) => `<option value="${i}" ${i === +x.day ? "selected" : ""}>${n}</option>`).join("")}</select></div>`
    : `<div class="fld"><label for="rd-${kind}">${T("Day of the month")}</label><select id="rd-${kind}" data-rep-day="${kind}">${Array.from({ length: 28 }, (_, i) => i + 1).map(n => `<option value="${n}" ${n === +x.day ? "selected" : ""}>${ordinal(n)}</option>`).join("")}</select></div>`;
  const last = { weekly: [r.lastWeeklySentAt, r.lastWeeklyResult], monthly: [r.lastMonthlySentAt, r.lastMonthlyResult], daily: [r.lastDailySentAt, r.lastDailyResult] }[kind];
  const next = x.on && x.recipients.length ? "Next email: " + fmtNext({ weekly: nextWeekly, monthly: nextMonthly, daily: nextDaily }[kind](x)) : (x.on ? "Add at least one email address to start sending." : "Switched off. Nothing will be sent.");
  const about = { weekly: "The orders since the last weekly report, as Excel (without the time-taken columns).",
    monthly: "Every order of the previous month (DHS_Master_YYYY-MM.xlsx), the copy for your master folder.",
    daily: "Dealer, party, phone and location of every order since the 1st of the month (DHS_Contacts_YYYY-MM.xlsx). Each day's file has everything so far; it starts afresh on the 1st." }[kind];
  return `<div class="repcard">
    <div class="head"><div><h3>${T(REP_LABEL[kind])}</h3>
      <p class="sub">${about}</p></div>
      <label class="switch"><input type="checkbox" data-rep-on="${kind}" ${x.on ? "checked" : ""}> Send</label></div>
    <div class="grid2">${daySel}<div class="fld"><label for="rt-${kind}">${T("Time (India)")}</label><select id="rt-${kind}" data-rep-time="${kind}">${times.map(t => `<option value="${t}" ${t === x.time ? "selected" : ""}>${time12(t)}</option>`).join("")}</select></div></div>
    <p class="repnext">${esc(next)}</p>
    ${x.recipients.length ? `<div class="tscroll"><table><tbody>${x.recipients.map(e => `<tr><td>${esc(e)}</td><td class="num"><button class="btn sm danger" data-act="rep-del" data-kind="${kind}" data-email="${esc(e)}">Remove</button></td></tr>`).join("")}</tbody></table></div>`
      : `<div class="empty"><b>No one on this list yet</b>Add an email address below.</div>`}
    <form class="repform" data-kind="${kind}"><input id="re-${kind}" type="email" required placeholder="name@gmail.com" aria-label="Email address for the ${kind} email"><button class="btn primary sm" type="submit">Add</button></form>
    <p class="hint">${last[0] ? `Last sent ${esc(fmtDT(last[0]))}` : "Not sent yet"}${last[1] ? " · " + esc(last[1]) : ""}</p></div>`;
}
function renderReport(){
  const box = $("reportBox"); if (!box) return;
  if (!S.isAdmin) { box.hidden = true; box.innerHTML = ""; return; }
  box.hidden = false;
  if (box.contains(document.activeElement) && document.activeElement.tagName === "INPUT" && document.activeElement.type === "email") return;
  const r = S.report || {}; const { w, m, d } = repSettings();
  box.innerHTML = `<div style="display:grid;gap:14px">
    <div><h3>${T("Report emails")}</h3><p class="sub">Choose who gets each email and when. Changes apply straight away. Emails usually arrive 5 to 10 minutes after the set time, sometimes later when GitHub is busy.</p></div>
    <div class="repgrid">${repCard("daily", d, r)}${repCard("weekly", w, r)}${repCard("monthly", m, r)}</div>
    <p class="hint">${r.lastCheckedAt ? `The email job last checked ${esc(fmtDT(r.lastCheckedAt))}.` : "The email job hasn't run yet. Set it up on GitHub once (see README); after that it checks every 30 minutes."}${r.lastError ? " Last problem: " + esc(r.lastError) : ""}</p></div>`;
}
// Admin: a red note at the top when the report email job has stopped (GitHub switches scheduled jobs off on public
// repositories after 60 days without an upload) or its last run failed. The job records every run in config/report.
// GitHub often runs its "every 30 minutes" schedules hours late when it is busy, so only a full day without any run
// counts as stopped (25 Nov 2026; it was 3 hours, which showed the note on ordinary late days).
const JOB_STALE = 24 * 3600e3;
function renderJobWarn(){
  const el = $("jobWarn"); if (!el) return;
  const r = S.isAdmin ? S.report : null, at = r && r.lastCheckedAt;
  let msg = "";
  if (at && Date.now() - at > JOB_STALE) msg = `<b>Report emails have stopped.</b> The email job last ran ${esc(fmtDT(at))}. GitHub switches it off after 60 days without an upload: open GitHub → DHS-Demo → Actions → Report emails and tap <b>Enable workflow</b>. This note goes away within an hour of it running again.`;
  else if (at && r.lastError) msg = `<b>The last report email check failed.</b> ${esc(r.lastError)} It tries again every 30 minutes. If this note stays, see "Report emails" in the README.`;
  el.innerHTML = msg; el.hidden = !msg;
}
// ---------- Maintenance: the Admin pauses the dashboard for everyone else (config/maintenance) ----------
// Staff get a full-screen "Under maintenance" message (it goes away by itself when switched off), and the database
// refuses any change from anyone but the Admin while it's on. The Admin keeps working and sees a red bar.
const MAINT_MSG = "The dashboard is under maintenance. Please check again after some time.";
function renderMaint(){
  const on = !!(S.maint && S.maint.on), staff = on && !!S.me && !S.isAdmin, ov = $("maint");
  if (ov) {
    const was = !ov.hidden; ov.hidden = !staff; document.body.classList.toggle("paused", staff);
    if (staff) { $("maintMsg").textContent = String(S.maint.msg || "").trim() || MAINT_MSG; if (!was) { const ms = $("menu"); if (ms && !ms.hidden) setMenu(false); $("maintRetry").focus(); } }
  }
  if ($("maintBar")) $("maintBar").hidden = !(on && S.isAdmin);
  const box = $("maintBox"); if (!box) return;
  box.hidden = !S.isAdmin; if (!S.isAdmin) return;
  $("maintOn").checked = on;
  $("maintLine").innerHTML = on ? `<b class="no">Paused.</b> Staff see the maintenance message and can't make changes.` : `<b class="yes">Open.</b> Everyone can use the dashboard as usual.`;
  if (document.activeElement !== $("maintText")) $("maintText").value = (S.maint && S.maint.msg) || "";
}
async function setMaint(on){
  try {
    await setDoc(fsDoc(fdb, "config", "maintenance"), { on, msg: $("maintText").value.trim(), by: S.me, at: Date.now() });
    toast(on ? "Dashboard paused for staff. Switch it off when you're done." : "Dashboard open again for everyone.");
  } catch(ex){ toast(failMsg(ex)); renderMaint(); }
}
$("maintOn").addEventListener("change", e => setMaint(e.target.checked));
$("maintOff").addEventListener("click", () => setMaint(false));
$("maintText").addEventListener("change", () => { if (S.maint && S.maint.on) setMaint(true); });   // edit the message while paused
$("maintRetry").addEventListener("click", () => refreshNow());
$("maintSignout").addEventListener("click", () => { stop(); signOut(auth).catch(() => {}); });
async function saveRep(kind, patch, msg){
  const next = { ...repOf(kind), ...patch };
  try { await setDoc(fsDoc(fdb, "config", "report"), { ...(S.report || {}), [kind]: next }); if (msg) toast(msg); }
  catch(e){ toast(failMsg(e)); throw e; }
}
document.addEventListener("change", e => {
  const t = e.target; const kind = t.dataset.repOn || t.dataset.repDay || t.dataset.repTime; if (!kind) return;
  const label = REP_LABEL[kind];
  if (t.dataset.repOn) saveRep(kind, { on: t.checked }, label + (t.checked ? " switched on" : " switched off")).catch(() => {});
  if (t.dataset.repDay) saveRep(kind, { day: +t.value }, label + " day saved").catch(() => {});
  if (t.dataset.repTime) saveRep(kind, { time: t.value }, label + " time saved: " + time12(t.value)).catch(() => {});
});
document.addEventListener("submit", async e => {
  const f = e.target.closest(".repform"); if (!f) return; e.preventDefault();
  const kind = f.dataset.kind, inp = $("re-" + kind), email = inp.value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast("Enter a valid email address.");
  const list = repOf(kind).recipients;
  if (list.includes(email)) return toast("That email is already on the list.");
  if (list.length >= 20) return toast("A list can hold up to 20 addresses.");
  inp.blur();
  try { await saveRep(kind, { recipients: [...list, email] }, email + " added"); inp.value = ""; } catch(e){}
  renderReport();
});
document.addEventListener("click", async e => {
  const b = e.target.closest('[data-act="rep-del"]'); if (!b) return;
  if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "Tap again"; setTimeout(() => { if (b.isConnected){ b.dataset.armed = ""; b.textContent = "Remove"; } }, 4000); return; }
  const kind = b.dataset.kind, list = repOf(kind).recipients;
  try { await saveRep(kind, { recipients: list.filter(x => x !== b.dataset.email) }, "Removed " + b.dataset.email); } catch(e){}
});

/* ---------- Dealers ---------- */
// the Admin fills the party book once from past orders (12 Dec 2026); later orders keep it up to date by themselves
function renderPartyBookPanel(){
  const box = $("partyBookPanel"); if (!box) return; box.hidden = !S.isAdmin; if (!S.isAdmin || box.dataset.done) return; box.dataset.done = "1";
  box.innerHTML = `<h3>${T("Party phone book")}</h3>
    <p class="sub">${T("When a dealer's party orders again, the order form fills in their phone and delivery location from their last order. New orders keep it up to date by themselves; fill it once from past orders so repeat parties are known from day one.")}</p>
    <div class="row-actions"><select id="pb-months" aria-label="How far back"><option value="3">Last 3 months</option><option value="6" selected>Last 6 months</option><option value="12">Last 12 months</option></select>
    <button class="btn" type="button" id="pb-fill">${T("Fill from past orders")}</button><span class="hint" id="pb-msg"></span></div>`;
  $("pb-fill").addEventListener("click", fillPartyBook);
}
async function fillPartyBook(){
  const btn = $("pb-fill"), msg = $("pb-msg"), months = +$("pb-months").value;
  const from = dayKey(Date.now() - months * 30.5 * 864e5), to = dayKey(Date.now());
  btn.disabled = true; msg.textContent = "Reading orders since " + fmtDay(from) + "…";
  try {
    const list = (await fetchOrders(from, to)).filter(o => o.dealer && o.party && digits10(o.phone).length === 10).sort((a, b) => a.orderAt - b.orderAt);
    const books = new Map();
    for (const o of list) { const dk = pKey(o.dealer), k = pKey(o.party); if (!dk || !k) continue;
      const b = books.get(dk) || (books.set(dk, { dealer: o.dealer, parties: {} }).get(dk)); b.dealer = o.dealer;
      b.parties[k] = partyEntry(b.parties, b.parties[k], { dealer: o.dealer, party: o.party, phone: o.phone, location: o.location, orderAt: o.orderAt }); b.parties[k].by = o.createdBy || ""; }
    // keep any entry saved since that is newer than the past orders
    let n = 0, batch = writeBatch(fdb), inBatch = 0;
    for (const [dk, b] of books) {
      const cur = await partyBook(b.dealer) || {};
      for (const [k, e] of Object.entries(b.parties)) if (cur[k] && (cur[k].at || 0) > (e.at || 0)) b.parties[k] = cur[k];
      Object.assign(cur, b.parties); n += Object.keys(b.parties).length;
      batch.set(fsDoc(fdb, "partybook", dk), { dealer: b.dealer, parties: b.parties, updatedAt: Date.now() }, { merge: true });
      if (++inBatch === 400) { await batch.commit(); batch = writeBatch(fdb); inBatch = 0; }
    }
    if (inBatch) await batch.commit();
    msg.textContent = `Done: ${n} parties of ${books.size} dealers, from ${list.length} orders since ${fmtDay(from)}.`;
  } catch (e) { msg.textContent = "Couldn't fill it: " + failMsg(e); }
  btn.disabled = false;
}
function renderDealers(){
  renderPartyBookPanel();
  const box = $("dealerEditor"), cnt = $("dealerCount");
  if (cnt) { cnt.textContent = "(" + S.dealers.length + ")"; cnt.hidden = !S.dealers.length; }   // "Authorised dealers (42)"
  if (box.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
  // Edit / Remove sit next to the name, so they're visible on phones without scrolling the table sideways.
  const rows = S.dealers.map((d,i) => `<tr><td><div class="dlrow"><b>${esc(d.name)}</b>${S.canEditDealer ? `<span class="dlacts"><button class="btn sm" data-act="dl-edit" data-i="${i}">Edit</button>${S.isAdmin ? `<button class="btn sm danger" data-act="dl-del" data-i="${i}">Remove</button>` : ""}</span>` : ""}</div></td>
    <td>${esc(d.contact)}</td><td>${esc(d.phone)}</td><td>${esc(d.area)}</td></tr>`).join("");
  box.innerHTML = `<div style="display:grid;gap:14px">
    ${S.dealers.length ? `<div class="tscroll"><table><thead><tr><th>${T("Dealer")}</th><th>${T("Contact person")}</th><th>${T("Phone")}</th><th>${T("Area")}</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : `<div class="empty"><b>No dealers added yet</b>${S.canAddDealer ? "Add your first authorised dealer below." : "An Admin adds dealers here."}</div>`}
    ${S.canAddDealer ? `<form class="grid" id="dealerForm" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))">
      <div class="fld"><label for="d-name">${T("Dealer name")} <span class="req">*</span></label><input id="d-name" required></div>
      <div class="fld"><label for="d-contact">${T("Contact person")}</label><input id="d-contact"></div>
      <div class="fld"><label for="d-phone">${T("Phone")}</label><input id="d-phone" inputmode="tel"></div>
      <div class="fld"><label for="d-area">${T("Area")}</label><input id="d-area"></div>
      <div class="fld" style="align-self:end"><button class="btn primary" type="submit">Add dealer</button></div></form>`
      : `<p class="hint">${S.canEditDealer ? "You can edit a dealer's contact person, phone and area. Only the Admin or a Supervisor can add dealers, and only the Admin can rename or remove one." : "Only the Admin or a Supervisor can add dealers."}</p>`}${S.canAddDealer && !S.isAdmin ? `<p class="hint">You can add dealers and edit their contact person, phone and area. Only the Admin can rename or remove a dealer.</p>` : ""}</div>`;
}
// The dealer record holds the names ("list": the Admin changes it; a Supervisor may add to the end) and
// each dealer's contact person, phone and area ("info", by name: the Admin, Supervisors and Dispatch may change it).
async function saveDealers(list, info){
  try { await updateDoc(fsDoc(fdb, "config", "dealers"), info ? { list, info } : { list }); toast("Dealer list saved"); } catch(e){ toast(failMsg(e)); }
}
// Edit a dealer: everyone except Viewers changes the contact person, phone and area; only the Admin renames.
function openDealerEdit(i){
  const d = S.dealers[i]; if (!d || !S.canEditDealer) return;
  $("sheetCard").innerHTML = `<div><h3>${T("Edit dealer")}</h3><p class="sub">${S.isAdmin ? "Renaming changes the name for new orders. Orders already saved keep the name they were entered with." : "You can change the contact person, phone and area. Only the Admin can rename a dealer."}</p></div>
    <form class="grid" id="dealerEditForm" data-name="${esc(d.name)}">
      <div class="fld wide">${S.isAdmin ? `<label for="dle-name">${T("Dealer name")} <span class="req">*</span></label>` : `<div class="lblrow"><label for="dle-name">${T("Dealer name")}</label><span class="lblnote">only the Admin can change</span></div>`}<input id="dle-name" value="${esc(d.name)}" ${S.isAdmin ? "required" : "disabled"}></div>
      <div class="fld h"><label for="dle-contact">${T("Contact person")}</label><input id="dle-contact" value="${esc(d.contact || "")}"></div>
      <div class="fld h"><label for="dle-phone">${T("Phone")}</label><input id="dle-phone" inputmode="tel" value="${esc(d.phone || "")}"></div>
      <div class="fld wide"><label for="dle-area">${T("Area")}</label><input id="dle-area" value="${esc(d.area || "")}"></div>
      <div class="actions wide fld"><button class="btn primary" type="submit">Save changes</button><button class="btn" type="button" data-act="close">Close</button></div>
    </form>`;
  $("sheet").hidden = false; $("sheet").dataset.id = "";
}
document.addEventListener("submit", async e => {
  if (e.target.id !== "dealerEditForm") return; e.preventDefault();
  const was = e.target.dataset.name, i = S.dealerList.findIndex(d => d.name === was);
  if (i < 0) { closeSheet(); return toast("This dealer was changed or removed meanwhile. Open it again."); }
  const name = S.isAdmin ? $("dle-name").value.trim().replace(/\s+/g, " ") : was;
  if (!name) return toast("Enter the dealer name.");
  if (name !== was && S.dealerList.some((d, k) => k !== i && d.name.toLowerCase() === name.toLowerCase())) return toast(name + " is already in the list.");
  const info = { ...S.dealerInfo }; delete info[was];
  info[name] = { contact: $("dle-contact").value.trim(), phone: $("dle-phone").value.trim(), area: $("dle-area").value.trim() };
  try {
    if (name !== was) {
      await updateDoc(fsDoc(fdb, "config", "dealers"), { list: S.dealerList.map((d, k) => k === i ? { ...d, name } : d), info });
      toast(`Renamed to ${name}. Orders already saved keep "${was}".`);
    } else {
      await updateDoc(fsDoc(fdb, "config", "dealers"), { info });
      toast("Dealer details saved");
    }
    closeSheet();
  } catch(ex){ toast(failMsg(ex)); }
});

/* ---------- edit sheet ---------- */
// Why this person can't change an order's details or cancel it ("" = they can).
function changeBlock(o){
  if (!S.canWrite) return "You have view-only access.";
  if (S.isAdmin) return "";
  if (o.status === "Dispatched") return "This order is dispatched. Only the Admin can change its details.";
  if (S.isDesk && o.createdBy !== S.me) return "You can change only the orders you entered. Ask a Supervisor or the Admin.";
  if (S.isDesk && dayKey(o.orderAt) !== S.today) return "You can change only the orders you entered today. Ask a Supervisor or the Admin.";
  return "";
}
function openEdit(id){
  const o = (S.all||[]).find(x => x.id === id); if (!o) return;
  const block = changeBlock(o), fixTime = o.status === "Dispatched" && S.canFixTime;
  $("sheetCard").innerHTML = `
    <div class="head"><div style="display:flex;gap:12px;align-items:center">${tok(o)}<div><h3>${T("Edit order")}</h3><div class="hint">Entered ${esc(fmtDT(o.createdAt))}${o.createdBy?" by "+esc(nameOf(o.createdBy)):""}</div>${o.updatedBy ? `<div class="hint">Last changed ${esc(fmtDT(o.updatedAt))} by ${esc(nameOf(o.updatedBy))}</div>` : ""}${o.status === "On hold" ? `<div class="hint holdinfo">${holdLine(o)}</div>` : ""}${o.schedAt != null ? `<div class="hint schinfo">Advance order: booked ${esc(fmtDT(o.orderAt))}, for ${esc(longDay(o.day))}</div>` : ""}${o.status === "Cancelled" && o.cancelledAt ? `<div class="hint">Cancelled ${esc(fmtDT(o.cancelledAt))}${o.cancelledBy ? " by " + esc(nameOf(o.cancelledBy)) : ""}${o.cancelNote ? " · Reason: " + esc(o.cancelNote) : ""}</div>` : ""}</div></div>${pill(o.status)}</div>
    <form class="grid" id="editForm">
      ${block ? `<div class="banner wide">${esc(block)}</div>` : ""}
      <div class="fld combo"><label for="e-dealer">${T("Dealer")} <span class="req">*</span></label><input id="e-dealer" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="e-dealer-list" placeholder="Type or pick a dealer" value="${esc(o.dealer)}"><div class="combo-list" id="e-dealer-list" role="listbox" hidden></div></div>
      <div class="fld"><label for="e-party">${T("Party / customer")}</label><input id="e-party" required value="${esc(o.party)}"></div>
      <div class="fld"><label for="e-phone">${T("Phone")}</label><input id="e-phone" value="${esc(o.phone)}"></div>
      <div class="fld"><label for="e-location">${T("Delivery location")}</label><input id="e-location" value="${esc(o.location)}"></div>
      <div class="fld wide"><label>${T("Products & bags (50 kg)")}</label><div class="items" id="e-items">${itemsInner("e-", itemsOf(o))}</div></div>
      <div class="fld"><div class="lblrow"><label for="e-orderAt">${T("Order date & time")}</label>${!S.canBackdate && !block ? '<span class="lblnote">Admin only</span>' : ""}</div><input type="datetime-local" id="e-orderAt" required value="${toLocalInput(o.orderAt)}"></div>
      ${o.status!=="Dispatched" ? `<div class="fld"><label for="e-mark">${T("Mark as")}</label><select id="e-mark"><option value="">${o.hold ? "On hold" : o.status === "Scheduled" ? "Scheduled for " + esc(fmtDay(o.day)) : "Pending (in queue)"}</option><option ${o.mark==="Cancelled"?"selected":""}>Cancelled</option></select></div>` : ""}
      ${fixTime ? `<div class="fld"><label for="e-exec">${T("Dispatched at")}</label><input type="datetime-local" id="e-exec" value="${toLocalInput(o.executedAt)}"></div>` : ""}
      ${o.status==="Dispatched" && !fixTime ? `<div class="fld"><label>${T("Dispatched at")}</label><div class="ro">${esc(fmtDT(o.executedAt))}</div></div>` : ""}
      <div class="fld"><label for="e-area">${T("Dispatch area")} <span class="req">*</span></label>${areaSelect("e-area", areaOf(o))}</div>
      <div class="fld h"><label for="e-depot">${T("Dispatch depot")}</label>${depotSelect("e-depot", o.depot, areaOf(o))}</div>
      <div class="fld h combo"><label for="e-vehicle">${T("Vehicle no.")}</label><input id="e-vehicle" data-kind="vehicle" role="combobox" aria-expanded="false" aria-controls="e-vehicle-list" autocomplete="off" value="${esc(o.vehicle)}" style="text-transform:uppercase"><div class="combo-list" id="e-vehicle-list" role="listbox" hidden></div></div>
      <div class="fld h"><label for="e-driver">${T("Driver")}</label><input id="e-driver" value="${esc(o.driver)}"></div>
<div class="fld h"><label for="e-driverPhone">${T("Driver's phone")}</label><input id="e-driverPhone" inputmode="tel" value="${esc(o.driverPhone)}"></div>
      <div class="fld wide"><label for="e-remarks">${T("Remarks")}</label><textarea id="e-remarks" rows="1">${esc(o.remarks)}</textarea></div>
      <div class="actions wide fld" style="justify-content:space-between">
        <div class="actions">${!block || fixTime ? '<button class="btn primary" type="submit">Save changes</button>' : ""}<button class="btn" type="button" data-act="close">Close</button></div>
        <div class="actions">${o.status === "On hold" && S.canHold ? `<button class="btn go sm" type="button" data-act="release" data-id="${esc(o.id)}">Release to queue</button>` : ""}${o.status === "Pending" && S.canHold ? `<button class="btn sm" type="button" data-act="hold" data-id="${esc(o.id)}">Put on hold</button>` : ""}${["Pending", "On hold", "Scheduled"].includes(o.status) && S.canHold ? `<button class="btn sm" type="button" data-act="resched" data-id="${esc(o.id)}">Change date</button>` : ""}${o.status === "Scheduled" && S.canHold ? `<button class="btn go sm" type="button" data-act="send-today" data-id="${esc(o.id)}">Send today</button>` : ""}${waBtn(o, o.status === "Dispatched" ? "WhatsApp dispatch update" : o.status === "Scheduled" ? "WhatsApp booking" : "WhatsApp place in line")}${o.status==="Dispatched" && S.canMark ? `<button class="btn sm" type="button" data-act="undeliver" data-id="${esc(o.id)}">Undo dispatch</button>`:""}
        ${S.isAdmin ? `<button class="btn sm danger" type="button" data-act="delete" data-id="${esc(o.id)}">Delete order</button>` : ""}</div>
      </div>
    </form>`;
  $("sheet").hidden = false; $("sheet").dataset.id = id; itemsTotal($("e-items"));
  // lock what this person may not change
  if (block) for (const el of $("editForm").querySelectorAll("input,select,textarea,.items button")) { if (el.id !== "e-exec") el.disabled = true; }
  else if (!S.canBackdate) $("e-orderAt").disabled = true;
}
function closeSheet(){ $("sheet").hidden = true; S.moveArm = null; }

function readForm(p){
  const v = id => $(p+id).value.trim();
  return { orderAt: fromLocalInput($(p+"orderAt").value), dealer: $(p+"dealer").value, party: v("party"), phone: v("phone"), location: v("location"),
    items: readItems(p), vehicle: isSelf(v("vehicle")) ? SELF : v("vehicle").toUpperCase(), driver: v("driver"), driverPhone: $(p+"driverPhone") ? v("driverPhone") : "", depot: $(p+"depot") ? $(p+"depot").value : "", remarks: v("remarks"),
    area: $(p+"area") ? $(p+"area").value : "" };
}
function validate(d, keepDealer){
  d.dealer = (d.dealer || "").trim();
  if (!d.dealer) return "Select a dealer.";
  const m = comboNames().find(n => n.toLowerCase() === d.dealer.toLowerCase());
  if (m) d.dealer = m; else if (!keepDealer || d.dealer !== keepDealer) return "Pick a dealer from the list. The Admin or a Supervisor adds new dealers under Settings → Dealers.";
  if (isNaN(d.orderAt)) return "Enter the order date and time.";
  if (d.depot && !DISP_FROM.includes(d.depot)) return "Pick a depot from the list.";
  if (!AREAS.includes(d.area)) return "Pick the dispatch area: TP/Harrawala, Rishikesh, Doiwala or Vikasnagar.";
  if (d.depot && d.depot !== FACTORY && depotArea(d.depot) !== d.area) return d.depot + " isn't in the " + d.area + " area. Pick one of its depots, or change the area.";
  if (!d.party) return "Enter the party / customer name.";
  const first = d.items[0] || {};
  if (!first.product || !(first.bags > 0)) return "Select the first product and enter its bags (a whole number above 0).";
  const clean = [];
  for (const it of d.items) {
    if (!it.product && !(it.bags > 0) && isNaN(it.bags)) continue;
    if (!it.product || !(it.bags > 0)) return "Each extra product needs both a product and its bags.";
    if (clean.some(c => c.product === it.product)) return it.product + " is added twice. Put all its bags on one line.";
    clean.push({ product: it.product, bags: it.bags });
  }
  d.items = clean; d.bags = clean.reduce((t, i) => t + i.bags, 0); d.brand = clean.map(i => i.product).join(", ");
  if (d.orderAt > Date.now() + 5*60000) return "Order time is in the future. Check the date.";
  return null;
}

/* ---------- events ---------- */
/* ---------- navigation: main tabs, and the switch inside Orders and Settings ---------- */
// To add a tab later: add a <button class="tab" data-v="NAME"> in index.html, a <section id="v-NAME"> (or a
// <div class="topview" id="t-NAME"> with its own switch), and list it in TOP below.
const TOP = { new: "v-new", orders: "t-orders", summary: "v-summary", brief: "v-brief", stock: "v-stock", settings: "t-settings" };
const SUBS = { orders: ["queue", "hold", "sched", "orders"], settings: ["dealers", "vehicles", "products", "team", "display"] };
S.sub = { orders: "queue", settings: "dealers" };
const onPage = (top, sub) => S.view === top && (!sub || S.sub[top] === sub);
function saveNav(){ if (DEMO.on) return; try { localStorage.setItem("cod.nav", JSON.stringify({ view: S.view, sub: S.sub })); } catch(e){} }
function showSub(top, sub){
  if (!SUBS[top] || !SUBS[top].includes(sub)) return;
  const btn = document.querySelector(`.segb[data-top="${top}"][data-sub="${sub}"]`); if (!btn || btn.hidden) sub = SUBS[top][0];
  S.sub[top] = sub;
  for (const b of document.querySelectorAll(`.segb[data-top="${top}"]`)) b.setAttribute("aria-selected", b.dataset.sub === sub ? "true" : "false");
  for (const p of SUBS[top]) $("v-" + p).hidden = p !== sub;
  saveNav();
}
function showView(v){
  if (!TOP[v]) v = "new";
  S.view = v;
  for (const t of document.querySelectorAll(".tab")) t.setAttribute("aria-selected", t.dataset.v === v ? "true" : "false");
  for (const [k, id] of Object.entries(TOP)) $(id).hidden = k !== v;
  if (SUBS[v]) showSub(v, S.sub[v]);
  if (v === "summary") loadSums($("s-month").value);
  document.body.classList.toggle("stockon", v === "stock");
  if (v === "stock") openStockFrame();
  if (v === "brief") openBrief();
  saveNav();
}
// Summary cards open All orders with the matching filter.
// Pending and On hold cover all dates and need no extra reads (open orders are always loaded);
// the month cards load that month's orders if they aren't on screen yet (same as tapping Load these dates).
function openOrdersList(kind, keep){
  const all = S.mine || [], m = $("s-month").value, dl = keep ? $("o-dealer").value : "*";
  let st = "", from = $("o-from").value, to = $("o-to").value;
  if (kind === "pending" || kind === "hold" || kind === "sched") {
    st = { pending: "Pending", hold: "On hold", sched: "Scheduled" }[kind];
    const days = all.filter(o => o.status === st && (dl === "*" || (o.dealer || "") === dl)).map(o => o.day).sort();
    from = days[0] && days[0] < S.today ? days[0] : kind === "sched" && days[0] ? days[0] : S.today;
    to = days.length && days[days.length - 1] > S.today ? days[days.length - 1] : S.today;
  } else {
    st = { dispatched: "Dispatched", cancelled: "Cancelled" }[kind] || "";
    if (!keep) { from = m + "-01"; const end = monthEnd(m); to = end < S.today ? end : S.today; }
  }
  $("o-status").value = st; $("o-from").value = from; $("o-to").value = to;
  if (!keep) { $("o-dealer").value = "*"; $("o-depot").value = "*"; $("o-q").value = ""; showView("orders"); showSub("orders", "orders"); window.scrollTo(0, 0); }
  if (!["Pending", "On hold", "Scheduled"].includes(st) && !rangeCovered(from, to)) { loadRange(); return; }
  renderOrders(all);
}
$("tabs").addEventListener("click", e => { const b = e.target.closest(".tab"); if (!b) return; showView(b.dataset.v); });

/* ---------- language switch ---------- */
function applyLang(){
  const hi = S.lang === "hi";
  for (const el of document.querySelectorAll("[data-t]")) {
    if (!el.dataset.en) el.dataset.en = el.textContent;
    el.textContent = t(el.dataset.en);
    if (hi && HI[el.dataset.en]) el.lang = "hi"; else el.removeAttribute("lang");
  }
  $("langTxt").textContent = hi ? "English" : "हिंदी";
  $("langTxt").lang = hi ? "en" : "hi";
  $("langBtn").setAttribute("aria-label", hi ? "Switch to English" : "हिंदी में देखें (Switch to Hindi)");
  // the rest of the screen, and the stock ledger if it is open
  const H = window.DHSHindi;
  if (H) { if (!applyLang.added) { H.add(HI, true); applyLang.added = true; } H.set(S.lang); }
  try { const f = $("stockFrame"), FH = f && f.dataset.on && f.contentWindow && f.contentWindow.DHSHindi; if (FH) FH.set(S.lang); } catch(e){}
}
function setLang(l){
  S.lang = l === "hi" ? "hi" : "en";
  if (!DEMO.on) try { localStorage.setItem("dhs.lang", S.lang); } catch(e){}
  applyLang();
  if (S.role) { render(); if (S.isAdmin) renderPerms(); if (S.lastId) showTicket(); }
}

/* ---------- Enter demo (28 Dec 2026): the Admin picks someone (or a designation nobody has yet) and the dashboard
   becomes theirs: their tabs, buttons, permissions and areas, on today's real orders. Nothing is saved (see DEMO at the top).
   No extra database reads: it is drawn from what the Admin's page already has. ---------- */
const DEMO_ROLES = ["dispatch", "dmo", "desk", "viewer"];
const DEMO_NOONE = "demo:";                                   // + role: a designation nobody has yet, with every area
const initials = n => (String(n || "").match(/[A-Za-z\u0900-\u097F]+/g) || ["?"]).slice(0, 2).map(w => w[0]).join("").toUpperCase();
const tt = s => { const H = window.DHSHindi, r = S.lang === "hi" && H ? H.tr(s) : null; return r || t(s); };   // for words inside lists (options)
const areasLine = m => Array.isArray(m.areas) && m.areas.length ? m.areas.filter(a => AREAS.includes(a)).join(", ") : "Every area";
function demoPeople(){
  return DEMO_ROLES.map(r => [r, S.members.filter(m => m.role === r && m.id !== DEMO.me).sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id)))]);
}
function openDemoPicker(){
  if (!S.isAdmin || DEMO.on) return;
  $("sheetCard").innerHTML = `<div><h3>${T("Enter demo")}</h3><p class="sub">${T("See the dashboard exactly as each person sees it: their tabs, buttons and areas, with today's real orders. Nothing you do in the demo is saved.")}</p></div>
    ${demoPeople().map(([r, L]) => `<div class="dgrp"><div class="dcap">${T(ROLE_LABEL[r])}</div>
      ${L.length ? L.map(m => `<button type="button" class="drow" data-demo="${esc(m.id)}"><span class="dmk" aria-hidden="true">${esc(initials(m.name || m.id))}</span><span class="dgrow"><b>${esc(m.name || m.id)}</b><small>${T(areasLine(m))}</small></span></button>`).join("")
        : `<button type="button" class="drow" data-demo="${DEMO_NOONE + r}"><span class="dmk none" aria-hidden="true">?</span><span class="dgrow"><b>${T("No one yet")}</b><small>${T("See it as someone new would, with every area")}</small></span></button>`}</div>`).join("")}
    <div class="actions"><button class="btn" type="button" data-act="close">${T("Close")}</button></div>`;
  $("sheet").hidden = false; $("sheet").dataset.id = "";
  setTimeout(() => { const b = $("sheetCard").querySelector(".drow"); if (b) b.focus(); }, 50);
}
function startDemo(id){
  if (!DEMO.on && !S.isAdmin) return;
  const noone = id.startsWith(DEMO_NOONE), role = noone ? id.slice(DEMO_NOONE.length) : null;
  const m = noone ? null : S.members.find(x => x.id === id && x.id !== (DEMO.me || S.me));
  if (noone ? !DEMO_ROLES.includes(role) : !(m && DEMO_ROLES.includes(m.role))) return;
  if (!DEMO.on) { DEMO.me = S.me; DEMO.on = true; closeStockFrame(); }
  DEMO.who = id; DEMO.role = noone ? role : m.role;
  closeSheet(); setMenu(false);
  S.me = noone ? "demo" : m.id;
  applyRole(DEMO.role, noone ? ROLE_LABEL[role] : (m.name || m.id), noone ? null : Array.isArray(m.areas) ? m.areas : null);
  if (S.isViewer) S.vehicles = [];
  S.lastId = null;
  document.documentElement.classList.add("demo");
  renderDemoBar();
  renderMaint(); renderPerms(); renderReads(); renderJobWarn(); renderReport();
  if (S.view === "brief") showView("new");
  checkStock();
  if (S.view === "stock") renderDemoStock();
  render(); window.scrollTo(0, 0);
}
function renderDemoBar(){
  const b = $("demoBar"); if (!b) return;
  b.hidden = !DEMO.on; if (!DEMO.on) return;
  const opts = demoPeople().map(([r, L]) => `<optgroup label="${esc(tt(ROLE_LABEL[r]))}">${(L.length ? L.map(m => [m.id, m.name || m.id]) : [[DEMO_NOONE + r, tt("No one yet")]])
    .map(([v, n]) => `<option value="${esc(v)}"${v === DEMO.who ? " selected" : ""}>${esc(n)}</option>`).join("")}</optgroup>`).join("");
  b.innerHTML = `<div class="wrap dbin"><span class="ddot" aria-hidden="true"></span>
    <span class="dtx"><b>${T("Demo")}</b><small>${T("Nothing is saved")}</small></span>
    <label class="dsel"><span class="sr">${T("Seeing the dashboard as")}</span><select id="demoSel">${opts}</select></label>
    <span class="drole">${T(ROLE_LABEL[DEMO.role])}</span>
    <button class="btn sm" type="button" id="demoExit">${T("Exit demo")}</button></div>`;
  document.documentElement.style.setProperty("--dbh", b.offsetHeight + "px");
}
function renderDemoStock(){
  const ph = $("demoStock"), f = $("stockFrame"); if (!ph || !f) return;
  ph.hidden = !DEMO.on; f.hidden = DEMO.on; if (!DEMO.on) return;
  const edit = S.isSup;   // the stock book lets the Admin, Supervisors and DMOs change it; everyone else with access only views
  ph.innerHTML = `<h3>${T("The stock book isn't part of the demo")}</h3>
    <p class="sub">${T("It has its own sign-in, so in the demo it would open as yours, with every right. Exit the demo to open it.")}</p>
    <p><b>${esc(S.myName)}</b>: ${T(edit ? "can see it and make changes." : "can see it, but can't change anything.")}</p>`;
}
document.addEventListener("click", e => {
  const t0 = e.target.closest && e.target.closest("[data-demo],#demoBtn,#demoExit,[data-g='signout'],#maintSignout,a.wa"); if (!t0) return;
  if (t0.id === "demoBtn") { e.preventDefault(); setMenu(false); openDemoPicker(); return; }
  if (t0.hasAttribute("data-demo")) { e.preventDefault(); startDemo(t0.getAttribute("data-demo")); return; }
  if (t0.id === "demoExit") { e.preventDefault(); t0.disabled = true; t0.textContent = t("Going back…"); location.reload(); return; }
  if (!DEMO.on) return;
  e.preventDefault(); e.stopImmediatePropagation();
  if (!$("menu").hidden) setMenu(false);
  toast(t0.matches("a.wa") ? "WhatsApp doesn't open in the demo." : "This is a demo. Tap Exit demo at the top to leave it.");
}, true);
document.addEventListener("change", e => { if (e.target.id === "demoSel" && DEMO.on) startDemo(e.target.value); });
window.addEventListener("resize", () => { if (DEMO.on) renderDemoBar(); });

/* ---------- theme (12 Dec 2026): dark by default; light if chosen under Settings → Display, kept on this device.
   Applied before the page draws (a line in index.html's head), and to the Stock page inside it. ---------- */
const themeNow = () => { try { return localStorage.getItem("dhs.theme") === "light" ? "light" : "dark"; } catch(e){ return "dark"; } };
function applyTheme(t){
  document.documentElement.setAttribute("data-theme", t);
  const m = $("themeColor"); if (m) m.setAttribute("content", t === "light" ? "#ffffff" : "#13171a");
  try { const f = $("stockFrame"); if (f && f.contentDocument) f.contentDocument.documentElement.setAttribute("data-theme", t); } catch(e){}
  for (const r of document.querySelectorAll('input[name="theme"]')) r.checked = r.value === t;
}
document.addEventListener("change", e => {
  if (e.target.name !== "theme") return;
  const t = e.target.value === "light" ? "light" : "dark";
  if (!DEMO.on) try { localStorage.setItem("dhs.theme", t); } catch(ex){}
  applyTheme(t); toast(t === "light" ? "Light mode on" : "Dark mode on");
});
applyTheme(themeNow());

/* ---------- account menu: Help, language, Sign out ---------- */
function setMenu(open, focusBtn){
  const m = $("menu"), b = $("menuBtn");
  if (open) m.classList.toggle("left", b.getBoundingClientRect().right < 260);
  m.hidden = !open; b.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) m.querySelector(".mi").focus(); else if (focusBtn) b.focus();
}
$("menuBtn").addEventListener("click", () => setMenu($("menu").hidden));
document.addEventListener("click", e => {
  if ($("menu").hidden || e.target.closest("#menuBtn")) return;
  const item = e.target.closest("#menu .mi");
  if (item || !e.target.closest("#menu")) setMenu(false, item && item.id === "langBtn");
});
// The depot stock ledger (stock.html) opens from a small "s" at the foot of the name menu and, for everyone allowed
// except DMOs, also from a "Stock" heading next to Summary. Both are there only for the Admin and the people on the
// ledger's access list (one read when the dashboard opens); for everyone else they don't exist, and the database
// refuses them anyway.
async function checkStock(){
  const b = $("stockBtn"), t = $("stockTab"); if (!b) return;
  let ok = S.isAdmin;
  if (!ok) { try { const a = await getDoc(fsDoc(fdb, "stockConfig", "access")); ok = a.exists() && Array.isArray(a.data().emails) && a.data().emails.includes(S.me); } catch(e){ ok = false; } }
  b.hidden = !ok;
  if (t) t.hidden = !ok || S.isDmo;
  layoutTabs();
  if (!ok && S.view === "stock") showView("new");
  else if (ok && (S.view === "stock" || (S.stockWanted && S.view === "new"))) showView("stock");
  S.stockWanted = false;
}
// The ledger opens as a heading like the others: stock.html in a frame below the tabs, loaded the first time it's
// opened and kept while the dashboard is open (switching headings costs no reads). It keeps nothing on the device.
function loadStockFrame(){
  const f = $("stockFrame"); if (!f || DEMO.on) return null;
  // a fresh copy each time Stock is first opened, so an upload shows at once instead of after the browser's 10-minute copy (2 Dec 2026)
  if (!f.dataset.on) { f.dataset.on = "1"; f.src = "daybook.html?t=" + Date.now(); }
  return f;
}
function openStockFrame(){
  if (DEMO.on) { renderDemoStock(); return; }
  if (!loadStockFrame()) return;
  window.scrollTo(0, 0); sizeStock();
}
function sizeStock(){
  const f = $("stockFrame"); if (!f || $("v-stock").hidden) return;
  const top = f.getBoundingClientRect().top + window.scrollY;
  f.style.height = Math.max(420, window.innerHeight - top - 4) + "px";
}
function closeStockFrame(){ const f = $("stockFrame"); if (f && f.dataset.on) { delete f.dataset.on; f.src = "about:blank"; } }
window.addEventListener("resize", sizeStock);
if (window.ResizeObserver) new ResizeObserver(sizeStock).observe(document.querySelector("header.top"));
for (const id of ["banner", "jobWarn", "maintBar"]) { const el = $(id); if (el && window.MutationObserver) new MutationObserver(sizeStock).observe(el, { attributes: true, attributeFilter: ["hidden"] }); }
$("stockBtn").addEventListener("click", () => showView("stock"));
$("menu").addEventListener("keydown", e => {
  const items = [...$("menu").querySelectorAll(".mi:not([hidden])")], i = items.indexOf(document.activeElement);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus(); }
  if (e.key === "Escape") { e.stopPropagation(); setMenu(false, true); }
  if (e.key === "Tab") setMenu(false);
});

/* ---------- help guide ----------
   help.html is a plain page on GitHub: no database reads. It opens only when someone taps Help,
   opens over the dashboard (so nothing reloads), and the installed app keeps a copy for offline use. */
const HELP_AT = { new: "new-order", queue: "queue", hold: "hold", sched: "advance", orders: "all-orders", summary: "summary", dealers: "dealers", vehicles: "vehicles", team: "team" };
let helpBack = false;
function helpSection(){ return S.view === "new" || S.view === "summary" ? HELP_AT[S.view] : HELP_AT[S.sub[S.view]] || "start"; }
function openHelp(sec){
  sec = sec || helpSection();
  const admins = S.members.filter(m => m.role === "admin").map(m => ({ name: m.name || "", email: m.id }));
  const f = $("helpFrame"), go = () => { try { f.contentWindow.helpAdmins(admins); f.contentWindow.helpGo(sec); } catch(e){} };
  $("helpPanel").hidden = false; document.body.style.overflow = "hidden";
  if (f.dataset.ready) go();
  else if (!f.dataset.loading) { f.dataset.loading = "1"; f.addEventListener("load", () => { f.dataset.ready = "1"; go(); }, { once: true }); f.src = "help.html"; }
  // so the phone's Back button closes the guide instead of leaving the dashboard
  if (!helpBack) { try { history.pushState({ dhsHelp: 1 }, ""); helpBack = true; } catch(e){} }
  $("helpClose").focus();
}
function hideHelp(){ $("helpPanel").hidden = true; document.body.style.overflow = ""; }
function closeHelp(){ if ($("helpPanel").hidden) return; hideHelp(); if (helpBack) { helpBack = false; try { history.back(); } catch(e){} } if (!$("app").hidden) $("menuBtn").focus(); }
window.addEventListener("popstate", () => { if (helpBack) { helpBack = false; hideHelp(); } });
$("helpBtn").addEventListener("click", () => openHelp());
$("helpClose").addEventListener("click", closeHelp);
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("helpPanel").hidden) closeHelp(); });
document.addEventListener("click", e => { const a = e.target.closest("[data-help]"); if (a) { e.preventDefault(); openHelp(a.dataset.help); } }, true);

$("langBtn").addEventListener("click", () => setLang(S.lang === "hi" ? "en" : "hi"));
applyLang();
document.addEventListener("click", e => { const b = e.target.closest(".segb"); if (b) showSub(b.dataset.top, b.dataset.sub); });

/* ---------- duplicate check: same dealer and same party (or phone) within 12 hours. Uses orders already on screen: no reads. */
const normName = s => (s || "").toLowerCase().replace(/[^a-z0-9\u0900-\u097f]+/g, " ").trim();

/* ---------- Party book (12 Dec 2026) ----------
   Each dealer's parties with the phone and location of their last order (partybook/<dealer key>, one record per dealer),
   so a repeat party's number is filled in by itself. Names match ignoring spaces, dots, capitals and "M/S". The latest
   number wins; up to three earlier numbers are kept and offered, in case two customers share a name. */
const pKey = s => String(s || "").toLowerCase().replace(/\bm\s*\/\s*s\b\.?/g, " ").replace(/[^a-z0-9\u0900-\u097f]+/g, "");
const PB = new Map();   // dealer key → promise of that dealer's parties
function partyBook(dealer){
  const k = pKey(dealer); if (!k) return Promise.resolve(null);
  if (!PB.has(k)) PB.set(k, getDoc(fsDoc(fdb, "partybook", k)).then(s => s.exists() ? (s.data().parties || {}) : {}).catch(() => { PB.delete(k); return {}; }));
  return PB.get(k);
}
function partyEntry(book, old, d){
  const ph = digits10(d.phone);
  const others = !old ? [] : [...(digits10(old.phone) !== ph ? [{ phone: old.phone, location: old.location || "", at: old.at || 0 }] : []), ...(old.others || [])]
    .filter((x, i, a) => digits10(x.phone) && digits10(x.phone) !== ph && a.findIndex(y => digits10(y.phone) === digits10(x.phone)) === i).slice(0, 3);
  return { party: String(d.party || "").trim(), phone: String(d.phone || "").trim(), location: String(d.location || "").trim() || (old && old.location) || "", at: d.orderAt || Date.now(), by: S.me || "", others };
}
// after an order is saved: remember its party's number (only a full 10-digit number; only when something changed)
async function rememberParty(d){
  if (!d || !d.dealer || !d.party || digits10(d.phone).length !== 10) return;
  const dk = pKey(d.dealer), k = pKey(d.party); if (!dk || !k) return;
  const book = await partyBook(d.dealer); if (!book) return;
  const old = book[k];
  if (old && digits10(old.phone) === digits10(d.phone) && (!String(d.location || "").trim() || old.location === String(d.location).trim()) && (old.at || 0) >= (d.orderAt || 0)) return;
  const entry = partyEntry(book, old, d); book[k] = entry;
  try { await setDoc(fsDoc(fdb, "partybook", dk), { dealer: d.dealer, parties: { [k]: entry }, updatedAt: Date.now() }, { merge: true }); } catch (e) {}
}
// the order form: the dealer's parties as suggestions, and the phone and location of a known party
async function partyFill(){
  const dealer = $("f-dealer").value, party = $("f-party").value, list = $("f-partyList"), note = $("f-partyNote");
  if (!list || !note) return;
  const book = await partyBook(dealer);
  if (dealer !== $("f-dealer").value) return;   // the dealer changed meanwhile
  list.innerHTML = book ? Object.values(book).sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 300).map(e => `<option value="${esc(e.party)}"></option>`).join("") : "";
  const e = book && party.trim() ? book[pKey(party)] : null;
  if (!e) { note.hidden = true; note.innerHTML = ""; note.dataset.key = ""; return; }
  // the same party still shown: leave the note as it is (a tap on one of its numbers is under way)
  const nk = pKey(dealer) + "|" + pKey(party); if (!note.hidden && note.dataset.key === nk) return;
  note.dataset.key = nk;
  const ph = $("f-phone"), loc = $("f-location");
  if (e.party && $("f-party").value.trim() !== e.party) $("f-party").value = e.party;   // the spelling used before, so names stay the same
  if (!ph.value.trim() || ph.value === S.autoPh) { ph.value = e.phone || ""; S.autoPh = ph.value; }
  if (e.location && (!loc.value.trim() || loc.value === S.autoLoc)) { loc.value = e.location; S.autoLoc = loc.value; }
  note.hidden = false;
  note.innerHTML = `<span>${T("Filled from the order of")} <b>${esc(fmtDay(dayKey(e.at || Date.now())))}</b>${e.by ? " · " + esc(nameOf(e.by)) : ""}. ${T("Change it if it's different.")}</span>`
    + ((e.others || []).length ? ` <span class="others">${T("Other numbers used for this name:")} ${e.others.map(x => `<button type="button" class="btn sm ghost" data-otherph="${esc(x.phone)}" data-otherloc="${esc(x.location || "")}">${esc(x.phone)}${x.location ? " · " + esc(x.location) : ""}</button>`).join(" ")}</span>` : "");
}
document.addEventListener("click", ev => {
  const b = ev.target.closest("[data-otherph]"); if (!b) return;
  $("f-phone").value = b.dataset.otherph; S.autoPh = b.dataset.otherph;
  if (b.dataset.otherloc) { $("f-location").value = b.dataset.otherloc; S.autoLoc = b.dataset.otherloc; }
  toast("Phone set to " + b.dataset.otherph);
});
const digits10 = s => (s || "").replace(/\D/g, "").slice(-10);
function findDup(d){
  const p = normName(d.party), ph = digits10(d.phone);
  return (S.all || []).filter(o => o.status !== "Cancelled" && (o.dealer || "") === d.dealer && Math.abs(o.orderAt - d.orderAt) < 12 * 3600e3
    && (normName(o.party) === p || (ph.length === 10 && digits10(o.phone) === ph))).sort((a, b) => b.orderAt - a.orderAt)[0] || null;
}
function clearDup(){ if (!S.dupOk) return; S.dupOk = null; $("saveBtn").textContent = "Add order"; $("formHint").textContent = ""; }
$("orderForm").addEventListener("input", clearDup);
$("f-party").addEventListener("change", partyFill);
$("f-party").addEventListener("blur", partyFill);
$("f-dealer").addEventListener("change", partyFill);
$("f-party").addEventListener("input", () => { const n = $("f-partyNote"); if (n && !n.hidden) { n.hidden = true; n.dataset.key = ""; } });
// the depot list follows the area picked (its depots and JK Factory)
function fillDepots(areaId, depotId){
  const a = $(areaId), d = $(depotId); if (!a || !d) return;
  const keep = d.value, list = depotsFor(a.value, "");
  d.innerHTML = `<option value="">Select depot</option>` + list.map(x => `<option value="${esc(x)}">${x === FACTORY ? "JK Factory (direct)" : esc(x)}</option>`).join("");
  d.value = list.includes(keep) ? keep : "";
}
// someone who looks after a single area gets it picked for them (they can still choose another)
function defaultArea(force){
  const a = $("f-area"); if (!a || (a.value && !force)) return;
  const mine = myAreas(); a.value = scoped() && mine.length === 1 ? mine[0] : ""; fillDepots("f-area", "f-depot");
}
$("f-area").addEventListener("change", () => fillDepots("f-area", "f-depot"));
document.addEventListener("change", e => { if (e.target.id === "e-area") fillDepots("e-area", "e-depot"); });
$("orderForm").addEventListener("change", clearDup);

$("orderForm").addEventListener("submit", e => {
  e.preventDefault();
  const d = readForm("f-"); if (!S.canBackdate) d.orderAt = Date.now();
  const err = validate(d);
  if (err) { $("formHint").textContent = err; return; }
  const deliver = $("f-deliver").value || S.today, oDay = dayKey(d.orderAt);
  if (deliver < oDay) { $("formHint").textContent = "The deliver-on date can't be before the order date."; return; }
  if (deliver > dayKey(Date.parse(S.today + "T12:00:00") + 90 * 864e5)) { $("formHint").textContent = "Pick a deliver-on date within the next 90 days."; return; }
  if (!fdb) { $("formHint").textContent = "Not connected to the database, so the order can't be saved."; return; }
  const dup = findDup(d), key = [d.dealer, normName(d.party), digits10(d.phone), d.bags].join("|");
  if (dup && S.dupOk !== key) {
    S.dupOk = key; $("saveBtn").textContent = "Save anyway";
    $("formHint").innerHTML = `<span class="dupwarn">Looks like a repeat of <b>${dup.token ? "the " + esc(ofDay(dup)) : "an order"}</b>: ${esc(dup.party)}, ${dup.bags} bags, ${esc(fmtDT(dup.orderAt))} (${esc(dup.status)}). Check, then tap <b>Save anyway</b> if this is a new order.</span>`;
    return;
  }
  clearDup();
  const ref = fsDoc(fsCollection(fdb, "orders"));
  const later = deliver > oDay && deliver > S.today, day = later ? deliver : oDay;   // only a date after today makes an advance order
  const data = { ...d, day, mark: "", open: true, dispatchedAt: null, dispatchedBy: null, createdAt: Date.now(), createdBy: S.me || null };
  if (later) data.schedAt = Date.parse(deliver + "T00:00:00");
  const away = !myAreas().includes(d.area) ? " It goes to the " + d.area + " team and won't show on your screens." : "";
  commit(setDoc(ref, data), [day], (later ? "Advance order for " + longDay(deliver) + ". It waits under Orders → Scheduled." : away ? "Order saved for " + d.area + "." : "") + away);
  rememberParty(data);
  $("formHint").textContent = ""; S.autoPh = S.autoLoc = ""; if ($("f-partyNote")) { $("f-partyNote").hidden = true; }
  for (const k of ["dealer","party","phone","location","vehicle","driver","driverPhone","depot","remarks"]) $("f-"+k).value = "";
  defaultArea(true);
  $("f-items").innerHTML = itemsInner("f-", []); itemsTotal($("f-items"));
  $("f-orderAt").value = toLocalInput(Date.now()); $("f-deliver").value = S.today;
  S.lastId = ref.id; showTicket();
  $("f-party").focus();
});
function showTicket(){
  const o = (S.all||[]).find(x => x.id === S.lastId); const box = $("lastTicket");
  if (!o) { box.hidden = true; return; }
  box.hidden = false;
  const et = etaFor(o), etx = et ? ` · expected around ${etaWhen(et)}, give or take ${etaSpread(o)}` : "";
  const ahead = o.queue ? (o.queue === 1 ? "Next to be dispatched" : `${o.queue - 1} order${o.queue - 1 === 1 ? "" : "s"} ahead of it`) + etx
    : o.status === "On hold" ? "On hold: out of the queue until released"
    : o.status === "Scheduled" ? "Advance order: goes into the queue on " + esc(longDay(o.day)) : esc(o.status);
  box.innerHTML = `<div class="ticket">
    <div class="stub"><span>${T("Order of the day")}</span><b>${ordHTML(o.token)}</b><span>${esc(fmtDay(o.day))}</span></div>
    ${o.status === "Scheduled" ? `<div class="stub s"><span>${T("Scheduled")}</span><b>${esc(fmtDay(o.day))}</b><span>${esc(longDay(o.day).split(",")[0])}</span></div>`
      : o.queue ? `<div class="stub q"><span>${T("In line")}</span><b>${ordHTML(o.queue)}</b><span>${T("for dispatch")}</span></div>`
      : o.status === "On hold" ? `<div class="stub h"><span>${T("On hold")}</span><b>${PAUSE}</b><span>${T("out of queue")}</span></div>` : ""}
    <div class="body"><strong>Saved: ${esc(o.party)}</strong><span class="hint">${o.bags} bags${o.dealer?" · "+esc(o.dealer):""} · ${ahead}</span>${o.status === "Pending" && S.canHold ? `<div class="actions" style="margin-top:6px">${waBtn(o, "Send on WhatsApp")}<button class="btn sm" type="button" data-act="hold" data-id="${esc(o.id)}">Put on hold</button></div>`
      : o.status === "On hold" && S.canHold ? `<div class="actions" style="margin-top:6px">${waBtn(o, "Send on WhatsApp")}<button class="btn go sm" type="button" data-act="release" data-id="${esc(o.id)}">Release to queue</button></div>`
      : waBtn(o, "Send on WhatsApp")}</div></div>`;
}

document.addEventListener("click", async e => {
  if (e.target.closest("a[href]")) return;
  const ed = e.target.closest("[data-edit]"); if (ed && !e.target.closest("[data-act]")) { if (S.canWrite) openEdit(ed.dataset.edit); else toast("View-only access: order details can't be opened."); return; }
  const b = e.target.closest("[data-act]"); if (!b) { if (e.target === $("sheet")) closeSheet(); return; }
  const act = b.dataset.act, id = b.dataset.id;
  const o = id ? (S.all || []).find(x => x.id === id) : null;
  if (act === "it-add") { const box = b.closest(".items"); const rows = box.querySelectorAll(".item"); if (rows.length < MAX_ITEMS) { rows[rows.length-1].insertAdjacentHTML("afterend", itemRow(b.dataset.p, {}, false)); const nr = box.querySelectorAll(".item"); nr[nr.length-1].querySelector("select").focus(); } itemsTotal(box); return; }
  if (act === "it-del") { const box = b.closest(".items"); b.closest(".item").remove(); itemsTotal(box); return; }
  if (act === "close") return closeSheet();
  if (act === "dispnote-x") { S.lastDisp = null; $("dispNote").hidden = true; return; }
  if (act === "mem-out") {
    if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "Tap again to sign out"; setTimeout(() => { if (b.isConnected){ b.dataset.armed = ""; b.textContent = "Sign out device"; } }, 4000); return; }
    const m = S.members.find(x => x.id === id); if (!m) return;
    try { await updateDoc(fsDoc(fdb, "members", id), { sess: (m.sess || 0) + 1, sessAt: Date.now(), device: ADMIN_SIGNOUT }); toast("Signed out. They can sign in again on one device."); }
    catch(ex){ toast(failMsg(ex)); }
    return;
  }
  if (act === "load-range") return loadRange();
  if (act === "brief-queue") { showView("orders"); showSub("orders", "queue"); return; }
  if (act === "prod-toggle") {
    const i = +b.dataset.i, list = S.products.map(p => ({ ...p })), p = list[i]; if (!p) return;
    if (p.active !== false && list.filter(x => x.active !== false).length <= 1) return toast("Keep at least one product on the order form.");
    p.active = p.active === false; b.disabled = true;
    await saveProducts(list, p.active ? p.name + " is back on the order form" : p.name + " is off the order form. Old orders keep it.");
    b.disabled = false; return;
  }
  if (act === "brief-stock") { showView("stock"); return; }
  if (act === "kpi") return openOrdersList(b.dataset.kpi, b.dataset.scope === "list");
  if (act === "deliver") { if (o && o.status === "On hold") return toast("Release it from hold first."); if (o && o.status === "Scheduled") return toast("This order is for " + longDay(o.day) + ". Tap Send today first."); if (o && (!hasVehicle(o) || !hasDepot(o) || !hasPhone(o))) return openDispatch(id); S.confirmId = id; render(); return; }
  if (["hold", "release", "resched", "send-today"].includes(act) && !S.canHold) return toast("Only a Supervisor or the Admin can do this.");
  if (["deliver", "undeliver"].includes(act) && !S.canMark) return toast("Only a Supervisor or the Admin marks orders dispatched.");
  if (act === "resched") return openResched(id);
  if ((act === "to-factory" || act === "to-depot") && !S.canHold) return toast("Only a Supervisor or the Admin can do this.");
  if (act === "to-factory" || act === "to-depot") {
    if (!o || o.status === "Dispatched" || o.status === "Cancelled") return toast("This order is " + (o ? o.status.toLowerCase() : "gone") + ".");
    if (S.confirmId === id) S.confirmId = null;
    const fac = act === "to-factory";
    commit(updateDoc(fsDoc(fdb, "orders", id), { depot: fac ? FACTORY : "", ...stamp() }), [o.day],
      fac ? "Moved to Direct from factory, below the queue." : "Back in the depot queue at its place by order time. Pick the depot at dispatch.", id);
    if (!$("sheet").hidden) closeSheet(); return;
  }
  if (act === "send-today") { setDay(o, S.today); if (!$("sheet").hidden) closeSheet(); return; }
  if (act === "deliver-tomorrow") { $("f-deliver").value = dayKey(Date.parse(S.today + "T12:00:00") + 864e5); return; }
  if (act === "deliver-today") { $("f-deliver").value = S.today; return; }
  if (act === "cancel") { if (S.confirmId === id) S.confirmId = null; openCancel(id); return; }
  if (act === "hold") { if (S.confirmId === id) S.confirmId = null; openHold(id); return; }
  if (act === "release") {
    commit(updateDoc(fsDoc(fdb, "orders", id), { hold: false, ...stamp() }), [o && o.day], "Released. It's back in the queue at its place by order time.", id);
    if (!$("sheet").hidden) closeSheet(); return;
  }
  if (act === "deliver-cancel") { S.confirmId = null; render(); return; }
  if (act === "deliver-ok") {
    const t = o ? dispTime(fromLocalInput($("c-time").value), o) : fromLocalInput($("c-time").value);
    if (isNaN(t)) return toast("Enter the dispatch time.");
    if (o && t < o.orderAt) return toast("Dispatch time can't be before the order time.");
    if (o && (!hasVehicle(o) || !hasDepot(o) || !hasPhone(o))) return openDispatch(id);
    S.confirmId = null; S.lastDisp = id;
    commit(orderWrite(id, o, { dispatchedAt: t, dispatchedBy: S.me || null, open: false, ...stamp() }), [o && o.day], "Marked dispatched · " + fmtDT(t), id);
    return;
  }
  if (act === "undeliver") {
    commit(orderWrite(id, o, { dispatchedAt: null, dispatchedBy: null, open: !(o && o.mark === "Cancelled"), ...stamp() }), [o && o.day], "Dispatch undone. Order is back in the queue.", id);
    closeSheet(); return;
  }
  if (act === "delete") {
    if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "Tap again to delete"; setTimeout(()=>{ if (b.isConnected){ b.dataset.armed=""; b.textContent="Delete order"; } }, 4000); return; }
    commit(orderWrite(id, o, null), [o && o.day], "Order deleted", id); closeSheet(); return;
  }
  if (act === "dl-del") {
    if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "Tap again"; setTimeout(()=>{ if (b.isConnected){ b.dataset.armed=""; b.textContent="Remove"; } }, 4000); return; }
    const i = +b.dataset.i, nm = (S.dealerList[i] || {}).name, list = S.dealerList.slice(); list.splice(i, 1);
    const info = { ...S.dealerInfo }; delete info[nm]; saveDealers(list, info); return;
  }
  if (act === "dl-edit") { openDealerEdit(+b.dataset.i); return; }
});

document.addEventListener("submit", async e => {
  if (e.target.id === "productForm") {
    e.preventDefault();
    const name = $("pr-name").value.trim().replace(/\s+/g, " ").slice(0, 40);
    const label = ($("pr-label").value.trim().replace(/\s+/g, " ") || name).toUpperCase().slice(0, 14);
    if (name.length < 2) { toast("Type the product's name."); return; }
    if (/[×,]/.test(name)) { toast("Leave out commas and × in the name."); return; }
    if (S.products.some(p => p.name.toLowerCase() === name.toLowerCase())) { toast(name + " is already on the list."); return; }
    const list = [...S.products.map(p => ({ ...p })), { name, key: productKeyFor(name, new Set(S.products.map(p => p.key))), label, active: true, addedBy: S.me || "", addedAt: Date.now() }];
    if (await saveProducts(list, name + " added. It's on the order form now.")) { $("pr-name").value = ""; $("pr-label").value = ""; }
    return;
  }
  if (e.target.id === "briefLimits") {
    e.preventDefault();
    const n = (id, lo, hi, def) => { const v = Number($(id).value); return isFinite(v) && v >= lo && v <= hi ? v : def; };
    const c = { pendingHours: n("bl-hours", 1, 48, BRIEF_DEFAULTS.pendingHours), pendencyBags: Math.round(n("bl-pend", 0, 1e6, BRIEF_DEFAULTS.pendencyBags)),
      reportBy: Math.round(n("bl-rep", 6, 20, BRIEF_DEFAULTS.reportBy)), updatedBy: S.me || null, updatedAt: Date.now() };
    try { await setDoc(fsDoc(fdb, "config", "brief"), c); $("briefLimits").hidden = true; toast("Alert limits saved"); } catch(ex){ toast(failMsg(ex)); }
    return;
  }
  if (e.target.id === "editForm") {
    e.preventDefault();
    const id = $("sheet").dataset.id; const orig = (S.all||[]).find(x => x.id === id); if (!orig) return closeSheet();
    if (changeBlock(orig)) {   // only the dispatch time may change here (Supervisor)
      if (!($("e-exec") && S.canFixTime)) return closeSheet();
      const t = fromLocalInput($("e-exec").value);
      if (isNaN(t) || t === orig.executedAt) return closeSheet();
      if (t < orig.orderAt) return toast("Dispatch time can't be before the order time.");
      commit(orderWrite(id, orig, { dispatchedAt: t, ...stamp() }), [orig.day], "Dispatch time updated", id); return closeSheet();
    }
    const d = readForm("e-"); if (!S.canBackdate) d.orderAt = orig.orderAt;
    const err = validate(d, orig.dealer); if (err) return toast(err);
    if (d.area !== areaOf(orig) && !myAreas().includes(d.area) && S.moveArm !== id + "|" + d.area) {
      S.moveArm = id + "|" + d.area;
      const b = $("editForm").querySelector('button[type="submit"]'); if (b) b.textContent = "Move to " + d.area;
      return toast("This order moves to " + d.area + " and leaves your screen. Tap \"Move to " + d.area + "\" to confirm.");
    }
    S.moveArm = null;
    const upd = { ...d, day: orig.schedAt != null ? orig.day : dayKey(d.orderAt), ...stamp() };   // an advance order keeps its delivery day
    if ($("e-mark")) upd.mark = $("e-mark").value;
    if (upd.mark === "Cancelled" && orig.hold) upd.hold = false;   // a cancelled order doesn't stay on hold
    if (upd.mark === "Cancelled" && orig.mark !== "Cancelled") { upd.cancelledBy = S.me || null; upd.cancelledAt = Date.now(); }
    const mark = upd.mark ?? orig.mark ?? "";
    let at = orig.executedAt ?? null;
    if ($("e-exec") && S.canFixTime) { const t = fromLocalInput($("e-exec").value);
      if (!isNaN(t) && t !== at) { if (t < d.orderAt) return toast("Dispatch time can't be before the order time."); upd.dispatchedAt = t; at = t; } }
    if (at != null && d.orderAt > at) return toast("Order time can't be after the dispatch time.");
    if (at != null && hasVehicle(orig) && !hasVehicle(d)) return toast("A dispatched order needs its vehicle number.");
    if (at != null && orig.depot && !d.depot) return toast("A dispatched order needs its dispatch depot.");
    if (at != null && hasPhone(orig) && !hasPhone(d)) return toast("A dispatched order needs the customer's phone number.");
    upd.open = mark !== "Cancelled" && at == null;
    commit(orderWrite(id, orig, upd), [orig.day, upd.day], d.area !== areaOf(orig) ? "Order moved to " + d.area : "Order updated", id); closeSheet();
    rememberParty({ ...orig, ...upd, orderAt: Date.now() });
  }
  if (e.target.id === "reschedForm") {
    e.preventDefault();
    const o = (S.all || []).find(x => x.id === $("sheet").dataset.id); const k = $("r-day").value;
    if (!o) return closeSheet();
    if (o.status === "Dispatched" || o.status === "Cancelled") { closeSheet(); return toast("This order is " + o.status.toLowerCase() + "."); }
    setDay(o, k); closeSheet(); return;
  }
  if (e.target.id === "dispForm") {
    e.preventDefault();
    const id = $("sheet").dataset.id, o = (S.all || []).find(x => x.id === id); if (!o) return closeSheet();
    if (o.status !== "Pending") { closeSheet(); return toast(o.status === "On hold" ? "Release it from hold first." : "This order is no longer in the queue."); }
    const upd = {};
    if ($("dp-phone")) {
      const ph = $("dp-phone").value.trim();
      if (ph.replace(/\D/g, "").length < 10) { $("dp-phone").classList.add("bad"); $("dp-phone").focus(); return toast("Enter the customer's phone number (10 digits). The order can't be dispatched without it."); }
      upd.phone = ph;
    }
    if ($("dp-vehicle")) {
      const raw = $("dp-vehicle").value.trim(), vehicle = isSelf(raw) ? SELF : raw.toUpperCase().replace(/\s+/g, " ");
      if (normV(vehicle).length < 4) { $("dp-vehicle").classList.add("bad"); $("dp-vehicle").focus(); return toast("Enter the vehicle number. The order can't be dispatched without it."); }
      const x = isSelf(vehicle) ? {} : vehicleOf(vehicle) || {};
      upd.vehicle = vehicle; upd.driver = $("dp-driver").value.trim() || (x.driver || "");
      upd.driverPhone = $("dp-driverPhone").value.trim() || (x.driverPhone || "");
    }
    if ($("dp-depot")) {
      if (!DISP_FROM.includes($("dp-depot").value)) { $("dp-depot").classList.add("bad"); $("dp-depot").focus(); return toast("Select the dispatch depot. The order can't be dispatched without it."); }
      upd.depot = $("dp-depot").value;
    }
    const t = dispTime(fromLocalInput($("dp-time").value), o);
    if (isNaN(t)) return toast("Enter the dispatch time.");
    if (t < o.orderAt) return toast("Dispatch time can't be before the order time.");
    S.lastDisp = id;
    commit(orderWrite(id, o, { ...upd, dispatchedAt: t, dispatchedBy: S.me || null, open: false, ...stamp() }), [o.day],
      "Marked dispatched · " + (upd.vehicle || o.vehicle) + " · " + (upd.depot || o.depot) + " · " + fmtDT(t), id);
    closeSheet(); return;
  }
  if (e.target.id === "cancelForm") {
    e.preventDefault();
    const id = $("sheet").dataset.id, o = (S.all || []).find(x => x.id === id); if (!o) return closeSheet();
    const block = !S.canWrite ? "You have view-only access." : o.status === "Dispatched" ? "This order is already dispatched." : o.status === "Cancelled" ? "This order is already cancelled." : "";
    if (block) { closeSheet(); return toast(block); }
    const upd = { mark: "Cancelled", open: false, cancelNote: $("cx-note").value.trim().slice(0, 120), cancelledBy: S.me || null, cancelledAt: Date.now(), ...stamp() };
    if (o.hold) upd.hold = false;
    if (S.confirmId === id) S.confirmId = null;
    commit(updateDoc(fsDoc(fdb, "orders", id), upd), [o.day], "Order cancelled. It stays in the records as Cancelled.", id);
    closeSheet(); return;
  }
  if (e.target.id === "holdForm") {
    e.preventDefault();
    const id = $("sheet").dataset.id, note = $("h-note").value.trim().slice(0, 120);
    commit(updateDoc(fsDoc(fdb, "orders", id), { hold: true, holdAt: Date.now(), holdBy: S.me || null, holdNote: note, ...stamp() }), [((S.all || []).find(x => x.id === id) || {}).day],
      "On hold. Find it under Orders → On hold.", id);
    closeSheet(); return;
  }
  if (e.target.id === "dealerForm") {
    e.preventDefault();
    const name = $("d-name").value.trim(); if (!name) return;
    if (S.dealers.some(d => d.name.toLowerCase() === name.toLowerCase())) return toast("That dealer is already in the list.");
    const list = [...S.dealerList, { name, contact: $("d-contact").value.trim(), phone: $("d-phone").value.trim(), area: $("d-area").value.trim() }];
    document.activeElement && document.activeElement.blur();
    await saveDealers(list);
  }
});

/* ---------- product lines ---------- */
const MAX_ITEMS = 5; let itemSeq = 0;
function itemsOf(o){ return (o.items && o.items.length) ? o.items : (o.brand ? [{ product: o.brand, bags: o.bags }] : []); }
function fmtItems(o){ return itemsOf(o).map(i => i.product + " × " + i.bags).join(", "); }
function itemRow(p, it, first){
  const k = ++itemSeq; const opts = [...PRODUCTS, ...(it.product && !PRODUCTS.includes(it.product) ? [it.product] : [])];
  return `<div class="item"><select class="it-prod" id="${p}prod-${k}" aria-label="Product"><option value="">Select product</option>${opts.map(n => `<option ${n === it.product ? "selected" : ""}>${esc(n)}</option>`).join("")}</select>
    <input class="it-bags" id="${p}bags-${k}" type="number" min="1" step="1" inputmode="numeric" placeholder="Bags" aria-label="Bags" value="${it.bags ?? ""}">
    ${first ? `<span></span>` : `<button type="button" class="btn sm xbtn" data-act="it-del" aria-label="Remove this product" title="Remove">×</button>`}</div>`;
}
function itemsInner(p, items){
  const list = items.length ? items : [{}];
  return list.map((it, i) => itemRow(p, it, i === 0)).join("") +
    `<div class="items-foot"><button type="button" class="btn sm" data-act="it-add" data-p="${p}" ${list.length >= MAX_ITEMS ? "hidden" : ""}>+ Add product</button><span class="hint it-total"></span></div>`;
}
function readItems(p){ return [...$(p+"items").querySelectorAll(".item")].map(r => ({ product: r.querySelector(".it-prod").value, bags: parseInt(r.querySelector(".it-bags").value, 10) })); }
function itemsTotal(box){
  const rows = box.querySelectorAll(".item"); let t = 0; rows.forEach(r => { const b = parseInt(r.querySelector(".it-bags").value, 10); if (b > 0) t += b; });
  const el = box.querySelector(".it-total"); if (el) el.textContent = t ? `Total ${t} bags (≈ ${tonnes(t)} t)` : "";
  const add = box.querySelector('[data-act="it-add"]'); if (add) add.hidden = rows.length >= MAX_ITEMS;
}
document.addEventListener("input", e => { const box = e.target.closest(".items"); if (box) itemsTotal(box); });

/* ---------- type-or-pick boxes: Dealer, and Vehicle (saved trucks, with Self always at the bottom) ---------- */
function comboNames(){ return S.dealers.map(d => d.name).filter(Boolean); }
function vehicleOptions(q){
  const k = normV(q);
  const nos = S.vehicles.map(x => x.no).filter(n => !k || normV(n).includes(k)).sort((a, b) => normV(a).localeCompare(normV(b)));
  return nos.map(n => `<div class="opt" role="option" data-v="${esc(n)}">${esc(n)}</div>`).join("")
    + (k && !nos.length && !"SELF".startsWith(k) ? `<div class="opt none">Not a saved vehicle. Keep typing, or pick Self.</div>` : "")
    + `<div class="opt self" role="option" data-v="${SELF}">Self <span class="hint">customer's own vehicle</span></div>`;
}
function comboOpen(inp){
  const list = inp.nextElementSibling; const q = inp.value.trim().toLowerCase();
  if (inp.dataset.kind === "vehicle") list.innerHTML = vehicleOptions(q);
  else {
    const names = comboNames().filter(n => !q || n.toLowerCase().includes(q));
    list.innerHTML = (names.length ? names.map(n => `<div class="opt" role="option" data-v="${esc(n)}">${esc(n)}</div>`).join("")
      : `<div class="opt none">${comboNames().length ? "No dealer matches" : "No dealers yet. Add them on the Dealers tab."}</div>`);
  }
  list.hidden = false; inp.setAttribute("aria-expanded", "true"); list.dataset.on = "-1";
}
function comboClose(inp){ const list = inp.nextElementSibling; list.hidden = true; inp.setAttribute("aria-expanded", "false"); }
function comboPick(inp, v){ inp.value = v; comboClose(inp); if (inp.dataset.kind === "vehicle") fillDriver(inp); if (inp.id === "f-dealer") partyFill(); }
document.addEventListener("focusin", e => { if (e.target.matches(".combo input")) comboOpen(e.target); });
document.addEventListener("focusout", e => { if (e.target.matches(".combo input")) setTimeout(() => { if (document.activeElement !== e.target) comboClose(e.target); }, 120); });
document.addEventListener("input", e => { if (e.target.matches(".combo input")) comboOpen(e.target); });
document.addEventListener("mousedown", e => {
  const o = e.target.closest(".combo-list .opt[data-v]"); if (!o) return;
  e.preventDefault(); comboPick(o.closest(".combo").querySelector("input"), o.dataset.v);
});
document.addEventListener("keydown", e => {
  if (e.target.matches(".combo input")) {
    const inp = e.target, list = inp.nextElementSibling;
    if (list.hidden && (e.key === "ArrowDown")) { comboOpen(inp); }
    const opts = [...list.querySelectorAll(".opt[data-v]")]; let i = +list.dataset.on;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); i = e.key === "ArrowDown" ? Math.min(opts.length - 1, i + 1) : Math.max(0, i - 1);
      opts.forEach((o, k) => o.classList.toggle("on", k === i)); list.dataset.on = i; if (opts[i]) opts[i].scrollIntoView({ block: "nearest" });
      return;
    }
    if (e.key === "Enter" && !list.hidden && i >= 0 && opts[i]) { e.preventDefault(); comboPick(inp, opts[i].dataset.v); return; }
    if (e.key === "Escape" && !list.hidden) { e.stopPropagation(); comboClose(inp); return; }
  }
  if (e.key === "Escape" && !$("sheet").hidden) closeSheet();
});
for (const id of ["o-from","o-to","o-dealer","o-depot","o-status","o-q"]) $(id).addEventListener("input", () => renderOrders(S.mine||[]));
$("s-month").addEventListener("input", () => { renderSummary(); loadSums($("s-month").value); });
$("sumRefresh").addEventListener("click", () => loadSums($("s-month").value, true));
$("sumRecalc").addEventListener("click", recalcMonth);

$("exportBtn").addEventListener("click", async () => {
  const rows = filtered(S.mine||[]);
  if (!rows.length) return toast("No orders in this view to download.");
  const from = $("o-from").value || "start", to = $("o-to").value || "today";
  try { saveWorkbook(`DHS_Orders_${from}_to_${to}.xlsx`, rows.slice().sort(byTime).map(excelRow), null); }
  catch(ex){ toast("Download didn't start. Try again."); }
});
function downloadFile(name, data, type){
  if (DEMO.on) return toast("Downloads are off in the demo.");   // nothing from the demo is kept, on the device either
  const blob = new Blob([data], { type }); const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}

/* ---------- Team (admin only) ---------- */
function renderTeam(){
  const box = $("teamBox"); if (!box) return;
  if (!S.isAdmin) { box.innerHTML = ""; return; }
  if (box.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
  const order = r => ROLES.indexOf(r);
  const list = S.members.slice().sort((a, b) => (order(a.role) - order(b.role)) || a.id.localeCompare(b.id));
  const dev = m => m.device === ADMIN_SIGNOUT ? `<span class="hint">${ADMIN_SIGNOUT}</span>`
    : m.sessAt ? `${esc(m.device || "")}<div class="hint">since ${esc(fmtDT(m.sessAt))}</div>` : '<span class="hint">Not signed in yet</span>';
  // areas (3 Dec 2026): ticks per person; the Admin always sees every area; not set yet = every area until ticked
  const areaCell = m => m.role === "admin" ? `<span class="hint">${T("All areas")}</span>`
    : `<div class="areaticks">${AREAS.map(a => `<label><input type="checkbox" data-areas="${esc(m.id)}" value="${esc(a)}" ${!Array.isArray(m.areas) || m.areas.includes(a) ? "checked" : ""}> ${esc(a)}</label>`).join("")}</div>`
      + (!Array.isArray(m.areas) ? `<div class="hint warn">${T("Not set yet: sees every area")}</div>` : !m.areas.length ? `<div class="hint warn">${T("No area: sees no orders")}</div>` : "");
  const rows = list.map(m => `<tr><td><b>${esc(m.name || "")}</b></td><td>${esc(m.id)}</td>
    <td><select data-role="${esc(m.id)}" aria-label="Role for ${esc(m.id)}" ${m.id === S.me ? "disabled" : ""}>${ROLES.map(r => `<option value="${r}" ${r === m.role ? "selected" : ""}>${ROLE_LABEL[r]}</option>`).join("")}</select></td>
    <td>${areaCell(m)}</td>
    <td>${dev(m)}</td>
    <td>${m.id === S.me ? '<span class="hint">You</span>' : `<div class="actions">${m.sessAt && m.device !== ADMIN_SIGNOUT ? `<button class="btn sm" data-act="mem-out" data-id="${esc(m.id)}">Sign out device</button>` : ""}<button class="btn sm danger" data-act="mem-del" data-id="${esc(m.id)}">Remove</button></div>`}</td></tr>`).join("");
  box.innerHTML = `<div style="display:grid;gap:14px">
    <div class="tscroll"><table><thead><tr><th>${T("Name")}</th><th>${T("Email (login ID)")}</th><th>${T("Role")}</th><th>${T("Dispatch areas")}</th><th>${T("Device")}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="hint">${T("Each person sees and handles only the orders of the areas ticked for them. The Admin sees every area. Anyone can enter an order for any area; it then shows to that area's people.")}</p>
    <form class="grid" id="memberForm" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr))">
      <div class="fld"><label for="m-name">${T("Name")}</label><input id="m-name" placeholder="e.g. Ramesh (office)"></div>
      <div class="fld"><label for="m-email">${T("Email")} <span class="req">*</span></label><input id="m-email" type="email" required placeholder="name@gmail.com"></div>
      <div class="fld"><label for="m-role">${T("Role")}</label><select id="m-role">${ROLES.map(r => `<option value="${r}" ${r === "desk" ? "selected" : ""}>${ROLE_LABEL[r]}</option>`).join("")}</select></div>
      <div class="fld"><span class="lbl">${T("Dispatch areas")}</span><div class="areaticks" id="m-areas">${AREAS.map(a => `<label><input type="checkbox" value="${esc(a)}"> ${esc(a)}</label>`).join("")}</div></div>
      <div class="fld" style="align-self:end"><button class="btn primary" type="submit">Add person</button></div>
    </form></div>`;
}
document.addEventListener("change", async e => {
  const box = e.target.closest("input[data-areas]"); if (!box) return;
  const id = box.dataset.areas, areas = [...document.querySelectorAll(`input[data-areas="${CSS.escape(id)}"]:checked`)].map(x => x.value);
  try { await updateDoc(fsDoc(fdb, "members", id), { areas }); toast(nameOf(id) + ": " + (areas.length ? areas.join(", ") : "no area")); }
  catch(ex){ toast(failMsg(ex)); }
  box.blur();
});
document.addEventListener("change", async e => {
  const sel = e.target.closest("select[data-role]"); if (!sel) return;
  try { await updateDoc(fsDoc(fdb, "members", sel.dataset.role), { role: sel.value }); toast("Role changed to " + ROLE_LABEL[sel.value]); }
  catch(ex){ toast(failMsg(ex)); }
});
document.addEventListener("submit", async e => {
  if (e.target.id !== "memberForm") return;
  e.preventDefault();
  const email = $("m-email").value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast("Enter a valid email address.");
  if (S.members.some(m => m.id === email)) return toast("That email is already on the team.");
  try {
    const areas = [...document.querySelectorAll("#m-areas input:checked")].map(x => x.value);
    if ($("m-role").value !== "admin" && !areas.length) return toast("Tick the areas this person looks after.");
    await setDoc(fsDoc(fdb, "members", email), { name: $("m-name").value.trim(), role: $("m-role").value, ...($("m-role").value !== "admin" ? { areas } : {}), addedBy: S.me, addedAt: Date.now() });
    document.activeElement && document.activeElement.blur();
    toast("Added " + email + ". They can sign in now.");
  } catch(ex){ toast(failMsg(ex)); }
});
document.addEventListener("click", async e => {
  const b = e.target.closest('[data-act="mem-del"]'); if (!b) return;
  if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "Tap again"; setTimeout(() => { if (b.isConnected){ b.dataset.armed = ""; b.textContent = "Remove"; } }, 4000); return; }
  try { await deleteDoc(fsDoc(fdb, "members", b.dataset.id)); toast("Removed. They can no longer sign in."); } catch(ex){ toast(failMsg(ex)); }
});

/* ---------- install as an app ---------- */
let installEvt = null;
const standalone = () => (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvt = e; $("installBtn").hidden = false; });
window.addEventListener("appinstalled", () => { $("installBtn").hidden = true; toast("Installed. Open DHS Logistics from your home screen."); });
if (!standalone()) $("installBtn").hidden = false;
$("installBtn").addEventListener("click", async () => {
  if (installEvt) { installEvt.prompt(); try { await installEvt.userChoice; } catch(e){} installEvt = null; return; }
  if (isIOS) return toast("On iPhone: tap the Share button in Safari, then Add to Home Screen.");
  toast("To install: open the browser menu (⋮) and choose Install app or Add to Home screen. Works in Chrome and Edge.");
});
if ("serviceWorker" in navigator && location.protocol === "https:" && !window.__DHS_PREVIEW) navigator.serviceWorker.register("sw.js").catch(() => {});

/* ---------- boot screen state ---------- */
const now = new Date();
$("f-orderAt").value = toLocalInput(Date.now());
$("f-deliver").value = $("f-deliver").min = dayKey(Date.now());
$("f-items").innerHTML = itemsInner("f-", []); itemsTotal($("f-items"));
$("o-from").value = S.today; $("o-to").value = S.today;
$("s-month").value = now.getFullYear() + "-" + pad(now.getMonth()+1);
// Reopen on the page the person last used (Team waits until we know they are Admin).
try { S.navSaved = JSON.parse(localStorage.getItem("cod.nav") || "null"); } catch(e){ S.navSaved = null; }
if (S.navSaved && S.navSaved.sub) Object.assign(S.sub, S.navSaved.sub);
// the ledger comes back after the access check (checkStock), so it never opens for someone no longer allowed
S.stockWanted = !!(S.navSaved && S.navSaved.view === "stock");
showView(S.navSaved && S.navSaved.view !== "stock" ? S.navSaved.view : "new");
render();
S.afterSix = Date.now() >= midnight(Date.now()) + SCHED_START;
setInterval(() => {
  if (onPage("orders", "queue") && !S.confirmId) renderQueue(S.mine||[]);
  if ($("f-orderAt").disabled) $("f-orderAt").value = toLocalInput(Date.now());
  const t = dayKey(Date.now());
  if (t !== S.today && S.me) { S.today = t; if ($("f-deliver").value < t) $("f-deliver").value = t; $("f-deliver").min = t; updateLiveDays(true); render(); loadEta(); }   // past midnight: today's list starts fresh
  const six = Date.now() >= midnight(Date.now()) + SCHED_START;   // 6 am: the day's advance orders join the queue
  if (six !== S.afterSix) { S.afterSix = six; if (S.me) { render(); loadEta(); } }
  renderJobWarn();
}, 60000);
setInterval(() => { if (onPage("settings", "vehicles")) renderVehicles(); }, 3600000);

/* ---------- Firebase ---------- */
const configured = firebaseConfig && firebaseConfig.apiKey && !String(firebaseConfig.apiKey).startsWith("PASTE");
// (fbApp, auth and fdb are declared near the top, so screens restored at start-up can check them safely)
if (configured) {
  fbApp = initializeApp(firebaseConfig); auth = getAuth(fbApp);
  try { fdb = initializeFirestore(fbApp, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }); }
  catch(e){ fdb = getFirestore(fbApp); }
}

const MARK = `<img class="logo" src="icons/logo.svg" alt="DHS Logistics logo" width="64" height="64">`;
function gate(mode, msg){
  if (mode === "ok") { $("gate").hidden = true; $("app").hidden = false; return; }
  $("gate").hidden = false; $("app").hidden = true;
  const u = auth && auth.currentUser; const email = u ? esc(u.email) : "";
  const head = `<div class="brand">${MARK}<div><h1>DHS Logistics - Orders Dashboard <span class="alpha">(Alpha)</span></h1><small>Dehradun and Harrawala orders. All rights are reserved to Niket Sharma.<br>Authorised staff only</small></div></div>`;
  let body = "";
  if (mode === "setup") body = `<div class="banner">Firebase isn't set up yet. Open <b>firebase-config.js</b> and paste your Firebase web app settings (see README).</div>`;
  if (mode === "loading") body = `<p class="hint">Checking sign-in…</p>`;
  if (mode === "signin") body = `
    <button class="btn" type="button" data-g="google"><svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#4285F4" d="M45 24.5c0-1.6-.1-3.1-.4-4.5H24v8.5h11.8c-.5 2.7-2.1 5-4.4 6.6v5.5h7.1c4.2-3.8 6.5-9.5 6.5-16.1z"/><path fill="#34A853" d="M24 46c5.9 0 10.9-2 14.5-5.4l-7.1-5.5c-2 1.3-4.5 2.1-7.4 2.1-5.7 0-10.5-3.8-12.2-9H4.5v5.7C8.1 41.1 15.5 46 24 46z"/><path fill="#FBBC05" d="M11.8 28.2c-.4-1.3-.7-2.7-.7-4.2s.3-2.9.7-4.2v-5.7H4.5C3 17.1 2 20.4 2 24s1 6.9 2.5 9.9l7.3-5.7z"/><path fill="#EA4335" d="M24 10.8c3.2 0 6.1 1.1 8.4 3.3l6.3-6.3C34.9 4.2 29.9 2 24 2 15.5 2 8.1 6.9 4.5 14.1l7.3 5.7c1.7-5.2 6.5-9 12.2-9z"/></svg>Sign in with Google</button>
    <div class="or"><span>or with email and password</span></div>
    <form id="pwForm" style="display:grid;gap:12px">
      <div class="fld"><label for="g-email">${T("Email")}</label><input id="g-email" type="email" required autocomplete="username"></div>
      <div class="fld"><label for="g-pass">${T("Password")}</label><input id="g-pass" type="password" required minlength="6" autocomplete="current-password"></div>
      <div class="actions"><button class="btn primary" type="submit">Sign in</button><button class="btn" type="button" data-g="signup">Create account</button></div>
      <button class="btn sm" type="button" data-g="reset" style="justify-self:start;border:0;padding-left:0;background:none">Forgot password?</button>
    </form>
    <p class="hint">First time with email? Enter your work email and a new password, then tap <b>Create account</b>. Your email must already be added by the Admin.</p>
    <p class="hint"><a href="help.html" data-help="signing-in">New here? Read the help guide</a></p>`;
  if (mode === "verify") body = `<p>We sent a verification link to <b>${email}</b>. Open it from your inbox, then come back and tap <b>I've verified</b>.</p>
    <div class="actions"><button class="btn primary" type="button" data-g="reload">I've verified</button><button class="btn" type="button" data-g="resend">Send link again</button><button class="btn" type="button" data-g="signout">Sign out</button></div>`;
  if (mode === "denied") body = `<div class="banner"><b>${email}</b> is not on the authorised list.</div><p class="hint">Ask your Admin to add this exact email under Settings → Team &amp; emails, then sign in again.</p>
    <div class="actions"><button class="btn" type="button" data-g="signout">Sign out</button></div>
    <p class="hint"><a href="help.html" data-help="signing-in">Read the help guide</a></p>`;
  $("gateCard").innerHTML = head + (msg ? `<div class="banner" role="alert">${esc(msg)}</div>` : "") + body;
}
function authMsg(e){
  const c = e && e.code || "";
  if (c.includes("invalid-credential") || c.includes("wrong-password") || c.includes("user-not-found")) return "Wrong email or password.";
  if (c.includes("email-already-in-use")) return "This email already has an account. Tap Sign in instead.";
  if (c.includes("weak-password")) return "Use a password of at least 6 characters.";
  if (c.includes("invalid-email")) return "Enter a valid email address.";
  if (c.includes("popup-closed") || c.includes("cancelled-popup")) return "";
  if (c.includes("unauthorized-domain")) return "This website address isn't allowed in Firebase yet. Add it under Authentication → Settings → Authorized domains.";
  if (c.includes("too-many-requests")) return "Too many attempts. Wait a few minutes and try again.";
  return "Sign-in failed: " + (e && e.message || "unknown error");
}
document.addEventListener("click", async e => {
  const b = e.target.closest("[data-g]"); if (!b || !auth) return;
  const g = b.dataset.g;
  try {
    if (g === "google") await signInWithPopup(auth, new GoogleAuthProvider());
    if (g === "signup") { const em = $("g-email").value.trim(), pw = $("g-pass").value;
      if (!em || pw.length < 6) return gate("signin", "Enter your email and a password of at least 6 characters.");
      const cred = await createUserWithEmailAndPassword(auth, em, pw); await sendEmailVerification(cred.user); }
    if (g === "reset") { const em = $("g-email").value.trim(); if (!em) return gate("signin", "Type your email first, then tap Forgot password.");
      await sendPasswordResetEmail(auth, em); gate("signin", "Password reset link sent to " + em + "."); }
    if (g === "resend") { await sendEmailVerification(auth.currentUser); gate("verify", "Link sent again. Check spam too."); }
    if (g === "reload") { await auth.currentUser.reload(); await auth.currentUser.getIdToken(true); boot(auth.currentUser); }
    if (g === "signout") await signOut(auth);
  } catch(ex){ const m = authMsg(ex); if (m) gate(auth.currentUser ? (auth.currentUser.emailVerified ? "denied" : "verify") : "signin", m); }
});
document.addEventListener("submit", async e => {
  if (e.target.id !== "pwForm") return; e.preventDefault();
  try { await signInWithEmailAndPassword(auth, $("g-email").value.trim(), $("g-pass").value); }
  catch(ex){ gate("signin", authMsg(ex)); }
});

/* ---------- live listeners ---------- */
let unsubs = [], daysUnsub = null;
const onErr = e => { $("conn").textContent = "Reconnect"; $("conn").classList.remove("ok");
  banner(e && e.code === "permission-denied" ? "Your access changed. Reload the page." : "Lost the live connection. Reload the page to reconnect."); };
// Keep a live listener on today + every day that still has pending orders (whole days, so tokens are right).
function updateLiveDays(force){
  const need = new Set([S.today, ...S.pending.map(o => o.day || dayKey(o.orderAt))]);
  let want = new Set([...(force ? [] : S.liveDays), ...need]);
  if (want.size > MAX_LIVE_DAYS) want = new Set([S.today, ...[...need].filter(d => d !== S.today).sort().reverse().slice(0, MAX_LIVE_DAYS - 1)]);
  if (force) for (const d of [...want]) if (!need.has(d)) want.delete(d);
  const list = [...want].sort(); const key = list.join(",");
  if (key === S.liveKey) return; S.liveKey = key;
  if (daysUnsub) daysUnsub();
  daysUnsub = onSnapshot(query(fsCollection(fdb, "orders"), where("day", "in", list)), s => {
    S.live = new Map(s.docs.map(d => [d.id, { id: d.id, ...d.data() }])); S.liveDays = new Set(list); render(); if (S.lastId) showTicket();
  }, onErr);
}
function stop(){ closeStockFrame(); unsubs.forEach(f => { try { f(); } catch(e){} }); unsubs = []; if (daysUnsub){ daysUnsub(); daysUnsub = null; }
  Object.assign(S, { report: null, usage: null, maint: null, pending: [], live: new Map(), liveDays: new Set(), liveKey: "", members: [], vehicles: [], range: { from:null, to:null, map:new Map(), at:null }, sums: new Map(), sumAt: {} });  renderMaint(); }

// Saves many records: 400 at a time in one go. Firebase's rules may refuse a large group (they can look up only
// a limited number of records per request); then that group is saved one record at a time instead.
async function writeAll(ops, progress){
  let done = 0;
  for (let i = 0; i < ops.length; i += 400) {
    const part = ops.slice(i, i + 400);
    try {
      const b = writeBatch(fdb);
      for (const [kind, ref, data] of part) kind === "set" ? b.set(ref, data) : b.update(ref, data);
      await b.commit();
    } catch(e) {
      if (!e || e.code !== "permission-denied") throw e;
      for (let j = 0; j < part.length; j += 10) {
        await Promise.all(part.slice(j, j + 10).map(([kind, ref, data]) => kind === "set" ? setDoc(ref, data) : updateDoc(ref, data)));
        if (progress) progress(done + j + Math.min(10, part.length - j), ops.length);
      }
    }
    done += part.length; if (progress) progress(done, ops.length);
  }
}

// One-time upgrade of data saved by the first version (separate "deliveries" records, no "day" field).
async function upgradeData(){
  let meta; try { meta = await getDoc(fsDoc(fdb, "config", "meta")); } catch(e){ return; }
  if (meta.exists() && (meta.data().schema || 0) >= 2) return;
  if (!S.isAdmin) { banner("The dashboard was updated. An Admin needs to sign in once to finish the upgrade. Until then, orders saved before the update may not show."); return; }
  banner("Upgrading saved orders for the new version. Please keep this page open…");
  const [os, ds] = await Promise.all([getDocs(fsCollection(fdb, "orders")), getDocs(fsCollection(fdb, "deliveries"))]);
  const del = new Map(ds.docs.map(d => [d.id, d.data()]));
  const ops = [], byDay = {};
  for (const d of os.docs) {
    const o = { id: d.id, ...d.data() }, de = del.get(o.id);
    const at = o.dispatchedAt ?? (de ? de.executedAt : null);
    const upd = { day: dayKey(o.orderAt), dispatchedAt: at ?? null, dispatchedBy: o.dispatchedBy ?? (de ? de.by || null : null) };
    upd.open = o.mark !== "Cancelled" && upd.dispatchedAt == null;
    ops.push(["update", fsDoc(fdb, "orders", o.id), upd]);
    (byDay[upd.day] ||= []).push(norm({ ...o, ...upd }));
  }
  for (const [day, list] of Object.entries(byDay)) ops.push(["set", fsDoc(fdb, "daysum", day), daySummary(day, list)]);
  await writeAll(ops, (done, all) => banner(`Upgrading saved orders for the new version (${done} of ${all}). Please keep this page open…`));
  await setDoc(fsDoc(fdb, "config", "meta"), { schema: 2, upgradedAt: Date.now(), by: S.me });   // only once everything else is saved
  banner(""); toast("Upgrade complete: " + os.size + " orders updated.");
}

/* ---------- one device per account ----------
   Each sign-in has a time set by Google (auth_time). The member record keeps the newest one ("sess");
   the database rules refuse any device whose sign-in is older, so only the latest device works. */
const ADMIN_SIGNOUT = "Signed out by Admin";
async function authTime(u){ const r = await u.getIdTokenResult(); return Number(r.claims.auth_time) || Math.floor(Date.parse(r.authTime) / 1000) || 0; }
function deviceName(){
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? "iPhone" : (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) ? "iPad"
    : /Android/.test(ua) ? (/Mobile/.test(ua) ? "Android phone" : "Android tablet") : /Windows/.test(ua) ? "Windows computer"
    : /Macintosh/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux computer" : "Device";
  const br = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /CriOS|Chrome\//.test(ua) ? "Chrome"
    : /FxiOS|Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "browser";
  return os + " · " + (standalone() ? "installed app" : br);
}
function kickOut(d, atStart){
  const where = d.device && d.device !== ADMIN_SIGNOUT ? ` (${d.device})` : "";
  S.kickMsg = d.device === ADMIN_SIGNOUT ? "Your Admin signed this device out. Sign in again to continue."
    : atStart ? `This account is now in use on another device${where}. Only one device can use an account at a time. Signing in here will sign that device out.`
    : `This account was just signed in on another device${where}, so it has been signed out here. Only one device can use an account at a time. If that wasn't you, tell your Admin.`;
  stop(); signOut(auth).catch(() => {});
}

// What this person may see and do (their designation and areas), and the parts of the screen that go with it.
// Used when signing in, and by Enter demo to show the dashboard as someone else.
function applyRole(role, name, areas){
  S.role = role; S.myName = name; S.meAreas = areas;
  S.isAdmin = S.role === "admin"; S.isSup = S.role === "dispatch" || S.role === "dmo"; S.isDmo = S.role === "dmo"; S.isDesk = S.role === "desk"; S.isViewer = S.role === "viewer";
  S.canWrite = !S.isViewer;                 // add, change and cancel orders (with the limits in changeBlock), WhatsApp
  applyRights();
  S.canBackdate = S.isAdmin;                // enter or change an order's date and time
  S.canRefresh = S.isAdmin || S.isSup;      // Summary: refresh older days' totals
  $("who").innerHTML = `<b>${esc(S.myName)}</b><span>${esc(S.me)}</span><span>${ROLE_LABEL[S.role]}</span>`;
  $("demoBtn").hidden = !S.isAdmin || DEMO.on;
  $("menuName").textContent = S.myName;
  document.querySelector('.segb[data-sub="team"]').hidden = !S.isAdmin;
  $("briefTab").hidden = !S.isAdmin; if (!S.isAdmin && S.view === "brief") showView("new");
  document.querySelector('.segb[data-sub="products"]').hidden = !S.isAdmin;
  layoutTabs();
  document.querySelector('.segb[data-sub="vehicles"]').hidden = S.isViewer;
  if (S.isViewer && onPage("settings", "vehicles")) showSub("settings", "dealers");
  $("f-orderAt").disabled = !S.canBackdate; $("f-orderAt-hint").hidden = S.canBackdate; $("f-orderAt").value = toLocalInput(Date.now());
  defaultArea(true);
  $("saveBtn").disabled = !S.canWrite; $("formHint").textContent = S.canWrite ? "" : "You have view-only access.";
  if (!S.isAdmin && onPage("settings", "team")) showSub("settings", "dealers");
}
async function boot(u){
  stop();
  if (!u) { const k = S.kickMsg; S.kickMsg = null; return gate("signin", k || undefined); }
  if (!u.emailVerified) return gate("verify");
  gate("loading");
  const email = u.email.toLowerCase(); S.me = email;
  let m;
  try { m = await getDoc(fsDoc(fdb, "members", email)); } catch(e){ return gate("denied"); }
  if (!m.exists() || !ROLES.includes(m.data().role)) return gate("denied");
  // one device per account: a newer sign-in elsewhere wins; otherwise this device becomes the account's device
  let at = 0;
  try { at = await authTime(u); } catch(e){}
  const md = m.data();
  if ((md.sess || 0) > at) return kickOut(md, true);
  if ((md.sess || 0) < at) {
    try { await updateDoc(fsDoc(fdb, "members", email), { sess: at, sessAt: Date.now(), device: deviceName() }); }
    catch(e){ S.devWarn = failMsg(e); }
  }
  S.myAt = at;
  applyRole(md.role, md.name || u.displayName || email, Array.isArray(md.areas) ? md.areas : null);
  if (S.isAdmin && S.view === "settings" && S.navSaved && S.navSaved.sub && S.navSaved.sub.settings === "team") showSub("settings", "team");
  S.navSaved = null;
  gate("ok"); banner("");
  if (S.devWarn) { banner("This device couldn't be registered as your one signed-in device (" + S.devWarn + "). Tell your Admin."); S.devWarn = null; }
  try { await upgradeData(); } catch(e){ banner("Upgrade didn't finish: " + failMsg(e) + " Reload the page to try again."); }
  listen(email);
  setTimeout(loadEta, 1500);   // after today's orders have arrived
  checkStock();
  if (S.view === "summary") loadSums($("s-month").value);
}
// The live lists: open orders (and the days they're on), vehicles, team, dealers, settings. Also used by Refresh.
function listen(email){
  $("conn").textContent = "Live"; $("conn").classList.add("ok");
  S.today = dayKey(Date.now());
  unsubs.push(onSnapshot(query(fsCollection(fdb, "orders"), where("open", "==", true)), s => {
    S.pending = s.docs.map(d => ({ id: d.id, ...d.data() })); updateLiveDays(); render();
  }, onErr));
  if (!S.isViewer) unsubs.push(onSnapshot(fsDoc(fdb, "config", "vehicles"), s => { S.vehicles = DEMO.on && S.isViewer ? [] : s.exists() && Array.isArray(s.data().list) ? s.data().list : []; render(); }, onErr));
  else S.vehicles = [];
  unsubs.push(onSnapshot(fsCollection(fdb, "members"), s => { S.members = s.docs.map(d => ({ id: d.id, ...d.data() }));
    const me = S.members.find(x => x.id === S.me); if (me) S.meAreas = Array.isArray(me.areas) ? me.areas : null; defaultArea(); render(); }, onErr));
  // signed in on another device later (or signed out by the Admin)? Then this device signs out.
  unsubs.push(onSnapshot(fsDoc(fdb, "members", email), s => { const d = s.exists() ? s.data() : null; if (d && (d.sess || 0) > S.myAt) kickOut(d, false); }, () => {}));
  unsubs.push(onSnapshot(fsDoc(fdb, "config", "dealers"), async s => {
    if (!s.exists() && S.isAdmin) { try { await setDoc(fsDoc(fdb, "config", "dealers"), { list: STARTER_DEALERS.map(name => ({ name, contact: "", phone: "", area: "" })) }); } catch(e){} return; }
    const dd = s.exists() ? s.data() : {};
    S.dealerList = Array.isArray(dd.list) ? dd.list : [];
    S.dealerInfo = dd.info && typeof dd.info === "object" ? dd.info : {};
    S.dealers = S.dealerList.map(d => ({ ...d, ...(S.dealerInfo[d.name] || {}), name: d.name })); render();
  }, onErr));
  if (S.isAdmin) unsubs.push(onSnapshot(fsDoc(fdb, "config", "report"), s => { S.report = s.exists() ? s.data() : null; renderReport(); renderJobWarn(); }, onErr));
  unsubs.push(onSnapshot(fsDoc(fdb, "config", "perms"), s => { S.perms = { ...PERM_DEFAULTS, ...(s.exists() ? s.data() : {}) }; applyRights(); render(); renderPerms(); }, onErr));
  unsubs.push(onSnapshot(fsDoc(fdb, "config", "maintenance"), s => { S.maint = s.exists() ? s.data() : null; renderMaint(); }, () => {}));
  renderPerms();
  // Admin: total database reads by everyone since Google's daily reset (posted every 30 minutes by the email job)
  renderReads();
  if (S.isAdmin) unsubs.push(onSnapshot(fsDoc(fdb, "config", "usage"), s => { S.usage = s.exists() ? s.data() : null; renderReads(); }, () => {}));
  // the product list (everyone: it fills the order form)
  unsubs.push(onSnapshot(fsDoc(fdb, "config", "products"), s => applyProducts(s.exists() ? s.data().list : null), () => {}));
  // the stock ledger link: on from the moment the Admin first opens this version
  unsubs.push(onSnapshot(fsDoc(fdb, "config", "stockLink"), async s => {
    S.linkFrom = s.exists() && typeof s.data().from === "number" ? s.data().from : null;
    if (!s.exists() && S.isAdmin) { try { await setDoc(fsDoc(fdb, "config", "stockLink"), { from: Date.now(), by: S.me || "" }); } catch(e){} }
  }, () => {}));
  if (S.isAdmin) {
    unsubs.push(onSnapshot(fsDoc(fdb, "config", "brief"), s => { S.brief.cfg = { ...BRIEF_DEFAULTS, ...(s.exists() ? s.data() : {}) }; renderBrief(); }, () => {}));
    unsubs.push(onSnapshot(fsDoc(fdb, "stockBrief", "latest"), s => { S.brief.snap = s.exists() ? s.data() : null; renderBrief(); }, () => { S.brief.snap = null; renderBrief(); }));
  }
}
function renderReads(){
  const b = $("readsBox"), u = S.isAdmin ? S.usage : null;
  if (!u || (u.reads == null && !u.error)) { b.hidden = true; return; }
  const n = u.reads;
  b.textContent = "Reads : " + (n == null ? "–" : Number(n).toLocaleString("en-IN"));
  b.className = "reads" + (n == null ? " off" : n > 45000 ? " red" : n > 30000 ? " amber" : "");
  b.title = u.error && n == null ? u.error : "Database reads by everyone since Google's daily reset (12:30 or 1:30 pm IST). Updated " + fmtDT(u.at) + ".";
  b.hidden = false;
}

/* ---------- Staff permissions: switches the Admin sets under Settings → Team & emails ----------
   Stored in config/perms; the database rules read the same switches, so a switched-off right is refused there too
   (except the Excel time-taken columns, which are only a screen setting). Missing = the usual setting below. */
const PERM_DEFAULTS = { dispMark: true, dispCancelAny: true, dispHold: true, supFixTime: true, supAddDealer: true, staffDealerEdit: true, staffVehicles: true, staffExcelTime: false };
// [key, switch label, line shown while ticked, line shown while unticked]
const PERMS = [
  ["Dispatch staff", [
    ["dispMark", "Mark orders dispatched, and undo",
      "Dispatch staff can mark orders dispatched.",
      "Dispatch staff can't mark orders dispatched. Only a Supervisor or the Admin can."],
    ["dispCancelAny", "Cancel any order not yet dispatched",
      "Dispatch staff can cancel any order that hasn't been dispatched.",
      "Dispatch staff can cancel only orders they entered themselves today. Anything else needs a Supervisor or the Admin."],
    ["dispHold", "Put on hold, release, change date and send today",
      "Dispatch staff can do all four.",
      "Dispatch staff can't do these. Only a Supervisor or the Admin can."]]],
  ["Supervisor and DMO", [
    ["supFixTime", "Correct the dispatch time of a dispatched order",
      "Supervisors and DMOs can fix a wrong dispatch time.",
      "Supervisors and DMOs can't fix it. Only the Admin can."],
    ["supAddDealer", "Add dealers",
      "Supervisors and DMOs can add new dealers.",
      "Supervisors and DMOs can't add dealers. Only the Admin can."]]],
  ["Supervisor, DMO and Dispatch staff", [
    ["staffDealerEdit", "Edit a dealer's contact person, phone and area",
      "Supervisors, DMOs and Dispatch staff can edit these. Renaming a dealer stays with the Admin.",
      "Supervisors, DMOs and Dispatch staff can't edit dealer details. Only the Admin can."],
    ["staffVehicles", "Add vehicles and paste tracking links",
      "Supervisors, DMOs and Dispatch staff can add trucks and tracking links.",
      "Supervisors, DMOs and Dispatch staff can't add trucks or links. Only the Admin can."],
    ["staffExcelTime", "Time-taken columns in their Excel downloads",
      "Their Excel files show how long each order took.",
      "Their Excel files leave out time taken. Only the Admin's files show it."]]],
];
const permItem = k => PERMS.flatMap(g => g[1]).find(x => x[0] === k);
function permLine(k, on){
  const it = permItem(k); if (!it) return "";
  return `<b class="${on ? "yes" : "no"}">${on ? "Allowed." : "Not allowed."}</b> ${esc(on ? it[2] : it[3])}`;
}
S.perms = { ...PERM_DEFAULTS };
function applyRights(){
  const p = S.perms, staff = S.isSup || S.isDesk;
  S.canMark = S.isAdmin || S.isSup || (S.isDesk && p.dispMark);          // mark dispatched and undo dispatch
  S.canHold = S.isAdmin || S.isSup || (S.isDesk && p.dispHold);          // hold, release, change date, send today
  S.canCancelAny = S.isAdmin || S.isSup || (S.isDesk && p.dispCancelAny);
  S.canFixTime = S.isAdmin || (S.isSup && p.supFixTime);                  // correct the dispatch time of a dispatched order
  S.canAddDealer = S.isAdmin || (S.isSup && p.supAddDealer);              // add dealers (renaming and removing: Admin)
  S.canEditDealer = S.isAdmin || (staff && p.staffDealerEdit);            // a dealer's contact person, phone and area
  S.canVehicles = S.isAdmin || (staff && p.staffVehicles);                // add vehicles, paste tracking links (removing: Admin)
  S.canExcelTime = S.isAdmin || (staff && p.staffExcelTime);              // time-taken columns in downloaded Excel files
}
function renderPerms(){
  const box = $("permBox"); if (!box) return;
  box.hidden = !S.isAdmin; if (!S.isAdmin) { box.innerHTML = ""; return; }
  box.innerHTML = `<div class="head"><div><h3>${T("Staff permissions")}</h3><p class="sub">Tick a box to allow it, untick to stop it. It applies to everyone with that designation straight away, and the line under each box says what's allowed right now. The Admin can always do everything.</p></div></div>
    ${PERMS.map(([group, list]) => `<div class="permgrp"><b>${esc(group)}</b>${list.map(([k, label]) => `<label class="perm"><input type="checkbox" id="perm-${k}" data-perm="${k}" ${S.perms[k] ? "checked" : ""}><span>${esc(label)}<small id="permline-${k}">${permLine(k, !!S.perms[k])}</small></span></label>`).join("")}</div>`).join("")}`;
}
document.addEventListener("change", async e => {
  const k = e.target.dataset && e.target.dataset.perm; if (!k || !S.isAdmin) return;
  const on = e.target.checked, label = (permItem(k) || [])[1] || k;
  const line = on => { const el = $("permline-" + k); if (el) el.innerHTML = permLine(k, on); };
  line(on);                                   // the line changes the moment the box is ticked or unticked
  try { await setDoc(fsDoc(fdb, "config", "perms"), { [k]: on, updatedBy: S.me, updatedAt: Date.now() }, { merge: true }); toast((on ? "Allowed: " : "Not allowed: ") + label); }
  catch(ex){ e.target.checked = !on; line(!on); toast(failMsg(ex)); }
});

/* ---------- Refresh (next to "Live") ----------
   Loads the newer version if one has been uploaded since this page opened; otherwise reconnects every live list
   and reloads the Summary totals, without reloading the page. Change APP_VERSION with every upload. */
const APP_VERSION = "2026-12-28";
async function refreshNow(){
  const b = $("refreshBtn"); if (!b || b.disabled || !S.me) return;
  b.disabled = true; b.classList.add("spin");
  try {
    const r = await fetch("app.js", { cache: "no-store" });
    const m = r.ok ? /const APP_VERSION = "([^"]+)"/.exec(await r.text()) : null;
    if (m && m[1] !== APP_VERSION) { toast("Loading the new version…"); setTimeout(() => location.reload(), 300); return; }
  } catch(e){}
  unsubs.forEach(f => { try { f(); } catch(e){} }); unsubs = [];
  if (daysUnsub){ daysUnsub(); daysUnsub = null; } S.liveKey = "";
  banner(""); listen(S.me);
  S.sumAt = {}; if (S.view === "summary") loadSums($("s-month").value, true);
  toast("Refreshed");
  setTimeout(() => { b.disabled = false; b.classList.remove("spin"); }, 600);
}
$("refreshBtn").addEventListener("click", refreshNow);
$("briefLimitsBtn").addEventListener("click", () => { const f = $("briefLimits"); f.hidden = !f.hidden; if (!f.hidden) { renderBriefLimits(); $("bl-hours").focus(); } });
$("briefStockBtn").addEventListener("click", () => { loadStockFrame(); toast("Opening Stock in the background. The figures refresh here in a few seconds."); });
setInterval(() => { if (S.isAdmin) renderBrief(); }, 60000);   // waiting times and the 11 am check move on by themselves
if (!configured) gate("setup");
else { gate("loading"); onAuthStateChanged(auth, u => boot(u)); }
