// Minimal Google Apps Script mock for testing Code.gs locally
const vm = require("vm"), fs = require("fs"), crypto = require("crypto");
function signed(buf) { return Array.from(buf).map(b => (b > 127 ? b - 256 : b)); }
function unsigned(arr) { return Buffer.from(arr.map(b => (b < 0 ? b + 256 : b))); }
function makeEnv(opts) {
  opts = opts || {};
  const propStore = {}, cacheStore = {}, mails = [], sheets = {};
  let quota = opts.quota === undefined ? 100 : opts.quota;
  function Sheet(name) { this.name = name; this.data = []; }
  Sheet.prototype.getDataRange = function () { const self = this; return { getValues: () => self.data.map(r => r.slice()) }; };
  Sheet.prototype.appendRow = function (row) { this.data.push(row.slice()); };
  Sheet.prototype.setFrozenRows = function () {};
  Sheet.prototype.getLastRow = function () { return this.data.length; };
  Sheet.prototype.getLastColumn = function () { return this.data[0] ? this.data[0].length : 0; };
  Sheet.prototype.getMaxRows = function () { return 1000; };
  Sheet.prototype.getRange = function (r, c, nr, nc) {
    const self = this; nr = nr || 1; nc = nc || 1;
    const api = {
      setValues(v) { for (let i = 0; i < nr; i++) { while (self.data.length < r + i) self.data.push([]); for (let j = 0; j < nc; j++) self.data[r - 1 + i][c - 1 + j] = v[i][j]; } return api; },
      setValue(v) { while (self.data.length < r) self.data.push([]); self.data[r - 1][c - 1] = v; return api; },
      getValues() { const out = []; for (let i = 0; i < nr; i++) { const row = []; for (let j = 0; j < nc; j++) row.push((self.data[r - 1 + i] || [])[c - 1 + j] === undefined ? "" : self.data[r - 1 + i][c - 1 + j]); out.push(row); } return out; },
      setFontWeight() { return api; }, setNumberFormat() { return api; }
    };
    return api;
  };
  const ss = {
    getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = new Sheet(n)),
    getSheets: () => Object.values(sheets), deleteSheet: s => { delete sheets[s.name]; }, getUrl: () => "mock", getId: () => "SHEETID"
  };
  const ctx = {
    console: { log() {}, error: (...a) => ctx.__consoleErrors.push(a.join(" ")) }, __consoleErrors: [],
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in propStore ? propStore[k] : null), setProperty: (k, v) => { propStore[k] = String(v); } }) },
    CacheService: { getScriptCache: () => ({ get: k => (k in cacheStore ? cacheStore[k] : null), put: (k, v, ttl) => { if (ttl > 21600) throw new Error("ttl too long"); cacheStore[k] = v; } }) },
    SpreadsheetApp: { openById: () => ss, create: () => ss },
    LockService: { getScriptLock: () => ({ tryLock: () => !opts.lockFails, releaseLock() {} }) },
    MailApp: {
      sendEmail: o => { if (opts.mailFails) throw new Error("Mail service failed"); mails.push(o); quota--; },
      getRemainingDailyQuota: () => quota
    },
    ContentService: { createTextOutput: s => ({ setMimeType() { return this; }, content: s }), MimeType: { JSON: "json" } },
    ScriptApp: { getScriptId: () => "SCRIPTID" },
    Utilities: {
      DigestAlgorithm: { MD5: "md5", SHA_256: "sha256" }, Charset: { UTF_8: "utf8" },
      computeDigest: (alg, v) => signed(crypto.createHash(alg).update(String(v), "utf8").digest()),
      computeHmacSha256Signature: (v, key) => signed(crypto.createHmac("sha256", key).update(String(v)).digest()),
      base64EncodeWebSafe: (v) => (typeof v === "string" ? Buffer.from(v, "utf8") : unsigned(v)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_"),
      base64DecodeWebSafe: s => signed(Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64")),
      newBlob: b => ({ getDataAsString: () => unsigned(b).toString("utf8") }),
      getUuid: () => crypto.randomUUID(),
      formatDate: (d, tz, f) => {
        const t = new Date(d.getTime() + 9 * 3600000), p = n => String(n).padStart(2, "0");
        return f.replace("yyyy", t.getUTCFullYear()).replace("MM", p(t.getUTCMonth() + 1)).replace("dd", p(t.getUTCDate())).replace("HH", p(t.getUTCHours())).replace("mm", p(t.getUTCMinutes())).replace("ss", p(t.getUTCSeconds()));
      }
    }
  };
  vm.createContext(ctx);
  const dir = require("path").join(__dirname, "..");
  vm.runInContext(fs.readFileSync(dir + "/Seed.gs", "utf8"), ctx, { filename: "Seed" });
  vm.runInContext(fs.readFileSync(dir + "/Code.gs", "utf8"), ctx, { filename: "Code" });
  propStore.SHEET_ID = "SHEETID";
  if (!opts.noSetup) ctx.setup();
  ctx.__mails = mails; ctx.__props = propStore; ctx.__cache = cacheStore; ctx.__sheets = sheets; ctx.__setQuota = q => { quota = q; };
  ctx.post = body => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(body) } }).content);
  ctx.rows = name => { const t = ctx.readTable(name); return t.rows; };
  return ctx;
}
module.exports = { makeEnv };
