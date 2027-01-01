const vm = require("vm"), fs = require("fs"), assert = require("assert");
const dir = require("path").join(__dirname, "..");
const html = fs.readFileSync(dir + "/index.html", "utf8");
const grab = name => { const i = html.indexOf(name); assert.ok(i >= 0, name); let depth = 0, j = html.indexOf("{", i); for (let k = j; k < html.length; k++) { if (html[k] === "{") depth++; if (html[k] === "}") { depth--; if (!depth) return html.slice(i, k + 1); } } };
const el = {}; const doc = { getElementById: id => (el[id] = el[id] || { innerHTML: "", checked: false }) };
const ctx = { document: doc, console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(dir + "/api.js", "utf8").split("// =====================================================================\n// エラーの自動報告")[0].replace(/^[\s\S]*?\/\/ ---------- 小さな道具 ----------/, ""), ctx);
vm.runInContext("let logRows = [], logHead = [];\n" + "let errMail = null;\n" + grab("function drawErrors()") + "\n" + grab("function errMailCard()"), ctx);
vm.runInContext(`
logHead = ["日時","エラー番号","分類","種類","場所","操作","利用者","エラー","直す場所","版","詳細"];
logRows = [
 {"日時":"2027-01-01 10:00:00","種類":"aaa","分類":"不具合","場所":"画面","操作":"点検の保存（submit_inspection）","利用者":"A（ログイン中）","エラー":"<b>x</b>","直す場所":"f（index.html 1行目）","版":"画面 1.12.0","詳細":"st"},
 {"日時":"2027-01-01 09:00:00","種類":"aaa","分類":"不具合","場所":"画面","操作":"点検の保存（submit_inspection）","利用者":"B（ログイン中）","エラー":"<b>x</b>","直す場所":"f（index.html 1行目）","版":"画面 1.11.0","詳細":"st"},
 {"日時":"2027-01-01 08:00:00","種類":"bbb","分類":"混み合い","場所":"サーバ","操作":"貸出","利用者":"C","エラー":"y","直す場所":"","版":"s1.11","詳細":""}];
errMail = { off:false, to:["a@x"], admins:[{email:"a@x",name:"管理"},{email:"b@x",name:"管理2"}], everyHours:6, perDay:10, quota:88 };
drawErrors();`, ctx);
const out = el.lgBody.innerHTML;
assert.ok(/2種類・3件/.test(out));
assert.ok(out.indexOf("<b>x</b>") < 0 && out.indexOf("&lt;b&gt;x&lt;/b&gt;") >= 0, "escaped");
assert.ok(/<td>2<\/td>/.test(out), "count 2 first");
assert.ok(out.indexOf("最初 2027-01-01 09:00:00") >= 0);
assert.ok(/id="emTo0" checked/.test(out) && !/id="emTo1" checked/.test(out));
assert.ok(/あと88通/.test(out));
console.log("ui ok");
