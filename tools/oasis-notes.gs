/* Oasis family notes: paste into a Google Apps Script attached to a Google Sheet (Extensions → Apps Script),
   then Deploy → New deployment → Web app, "Execute as: Me", "Who has access: Anyone". Copy the web app URL
   into Hodios (Oasis range settings → Family notes address). The sheet gets one row per note. */
const COLS = ["when", "site", "siteName", "who", "overall", "loo", "safety", "flags", "text"];
function sheet_(){
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  if (sh.getLastRow() === 0) sh.appendRow(COLS);
  return sh;
}
function doGet(){
  const v = sheet_().getDataRange().getValues(), head = v.shift();
  const rows = v.map(r => Object.fromEntries(head.map((h, i) => [h, h === "site" ? String(r[i]) : r[i]])));
  return ContentService.createTextOutput(JSON.stringify({rows})).setMimeType(ContentService.MimeType.JSON);
}
function doPost(e){
  const n = JSON.parse(e.postData.contents), sh = sheet_();
  // text starting with = + - @ would run as a formula when the sheet is opened: store it as plain text
  const clip = (s, k) => { s = String(s == null ? "" : s).slice(0, k); return /^[=+\-@]/.test(s) ? "'" + s : s; };
  if (e.postData.contents.length > 6000) return ContentService.createTextOutput(JSON.stringify({ok:false, why:"too big"})).setMimeType(ContentService.MimeType.JSON);
  const num = x => { x = Number(x); return x >= 1 && x <= 5 ? x : ""; };
  sh.appendRow([new Date(), "'" + String(n.site).slice(0, 80), clip(n.siteName, 120), clip(n.who, 40), num(n.overall), num(n.loo), num(n.safety), clip(n.flags, 200), clip(n.text, 2000)]);
  return ContentService.createTextOutput(JSON.stringify({ok:true})).setMimeType(ContentService.MimeType.JSON);
}
