/* ===================== 29 World™ — Report card PDF export =====================
   Writes a real .pdf file straight from the browser, with no library and
   no network call. "Print" already existed and relies on the browser's
   print dialog (and whatever the student picks in it); this gives a
   one-click file that always looks the same and always lands in Downloads.

   How it works: a PDF is just a text-ish container of numbered objects
   followed by a cross-reference table of their byte offsets. We only need
   a tiny subset of it —
     - the 14 "standard" fonts (Helvetica / Helvetica-Bold), which every
       reader has built in, so nothing has to be embedded
     - one content stream per page, made of text-showing (Tj) and
       filled-rectangle (re f) operators
   Everything is built as a string of single-byte characters so a byte
   offset is just a character index, which is what makes the xref table
   straightforward to get right.

   Because the standard fonts are used with /WinAnsiEncoding, any character
   outside Latin-1 (★, ✓, curly quotes) has to be folded down to something
   that exists — see pdfAscii(). Anything unmapped becomes "?" rather than
   silently corrupting the file.
================================================================================ */

const PDF_PAGE_W = 595.28;   // A4 in points
const PDF_PAGE_H = 841.89;
const PDF_MARGIN = 46;
const PDF_CONTENT_W = PDF_PAGE_W - PDF_MARGIN * 2;

const PDF_COLORS = {
  navy: [0.122, 0.169, 0.267],
  ink: [0.102, 0.133, 0.2],
  muted: [0.412, 0.451, 0.537],
  line: [0.886, 0.906, 0.941],
  gold: [0.788, 0.604, 0.180],
  mint: [0.180, 0.596, 0.451],
  coral: [0.831, 0.314, 0.227],
  white: [1, 1, 1]
};

/* Standard Helvetica advance widths, in 1/1000 em, for printable ASCII
   (character codes 32 through 126), from the font's AFM metrics. Measuring
   letters too prevents wide names and category labels overlapping values. */
const PDF_W = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const PDF_W_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
const PDF_AVG_W = 512;
const PDF_MACRONS = "ĀĒĪŌŪāēīōū";
// Base-14 fonts support named glyphs outside WinAnsi. Reserve ten otherwise
// unused bytes for Māori vowels rather than replacing students' names with '?'.
const PDF_ENCODING = "<< /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [128 /Amacron /Emacron /Imacron /Omacron /Umacron /amacron /emacron /imacron /omacron /umacron] >>";

function pdfTextWidth(str, size, bold) {
  let total = 0;
  const widths = bold ? PDF_W_BOLD : PDF_W;
  for (const ch of String(str)) {
    const plain = PDF_MACRONS.includes(ch) ? ch.normalize("NFD")[0] : ch;
    const index = plain.charCodeAt(0) - 32;
    total += index >= 0 && index < widths.length ? widths[index] : PDF_AVG_W;
  }
  return (total / 1000) * size;
}

function pdfWrapText(str, size, width, bold) {
  const lines = [];
  let line = "";
  for (const word of String(str).split(/\s+/)) {
    if (!word) continue;
    const next = line ? line + " " + word : word;
    if (pdfTextWidth(next, size, bold) <= width) { line = next; continue; }
    if (line) { lines.push(line); line = ""; }
    // Long names and unbroken labels need a break within the word too.
    for (const ch of word) {
      if (line && pdfTextWidth(line + ch, size, bold) > width) { lines.push(line); line = ""; }
      line += ch;
    }
  }
  if (line || !lines.length) lines.push(line);
  return lines;
}

// Folds the app's typography down to Latin-1, then escapes the three
// characters that are special inside a PDF string literal.
function pdfAscii(str) {
  const map = {
    "\u2122": "\x99", // WinAnsi trademark glyph
    "—": "-", "–": "-", "‘": "'", "’": "'", "“": '"', "”": '"',
    "…": "...", "★": "*", "☆": "*", "×": "x", "−": "-",
    "→": "->", "›": ">", " ": " ", "•": "-"
  };
  let out = "";
  for (const ch of String(str === undefined || str === null ? "" : str)) {
    const macron = PDF_MACRONS.indexOf(ch);
    if (macron >= 0) { out += String.fromCharCode(128 + macron); continue; }
    const mapped = map[ch] !== undefined ? map[ch] : ch;
    for (const c of mapped) {
      const code = c.charCodeAt(0);
      out += code <= 255 ? c : "?";
    }
  }
  return out.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/* ---------------- The document builder ----------------
   Keeps a cursor (this.y) running down the page and starts a new page
   whenever a piece of content wouldn't fit, so callers never have to think
   about pagination. */
function pdfDoc() {
  return {
    pages: [],
    stream: "",
    y: 0,

    _startPage() {
      if (this.stream) this.pages.push(this.stream);
      this.stream = "";
      this.y = PDF_PAGE_H - PDF_MARGIN;
    },
    // Reserve vertical space; breaks to a new page if it won't fit.
    need(h) {
      if (!this.stream && !this.pages.length) this._startPage();
      if (this.y - h < PDF_MARGIN + 26) { this._startPage(); return true; }
      return false;
    },
    color(c) { return `${c[0].toFixed(3)} ${c[1].toFixed(3)} ${c[2].toFixed(3)}`; },

    rect(x, y, w, h, c) {
      this.stream += `q ${this.color(c)} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f Q\n`;
    },
    text(str, x, y, size, opts) {
      opts = opts || {};
      const font = opts.bold ? "/F2" : "/F1";
      const c = opts.color || PDF_COLORS.ink;
      let tx = x;
      if (opts.align === "right") tx = x - pdfTextWidth(str, size, opts.bold);
      this.stream += `BT ${this.color(c)} rg ${font} ${size} Tf ${tx.toFixed(2)} ${y.toFixed(2)} Td (${pdfAscii(str)}) Tj ET\n`;
    },

    /* ---- higher-level pieces ---- */
    heading(str, followingHeight) {
      // Keep the heading with the first row or two lines of explanation.
      // Reserving only the heading stranded empty-section text on the next page.
      this.need(42 + (followingHeight || 36));
      this.y -= 24;
      this.rect(PDF_MARGIN, this.y + 15, PDF_CONTENT_W, 1, PDF_COLORS.line);
      this.y -= 2;
      this.text(str, PDF_MARGIN, this.y, 12.5, { bold: true, color: PDF_COLORS.navy });
      this.y -= 16;
    },
    // A paragraph, wrapped to the page width.
    para(str, opts) {
      opts = opts || {};
      const size = opts.size || 9.5;
      const lines = pdfWrapText(str, size, PDF_CONTENT_W);
      lines.forEach(l => {
        this.need(size + 6);
        this.y -= size + 2;
        this.text(l, PDF_MARGIN, this.y, size, { color: opts.color || PDF_COLORS.muted });
        this.y -= 2;
      });
      this.y -= 1;
    },
    // Net worth over time — the same line as on the report page: green where
    // it went up, red where it went down, drawn by date. pts: [{ t, v }].
    trend(pts) {
      const h = 70, w = 300;
      this.need(h + 30);
      this.y -= h + 6;
      const x0 = PDF_MARGIN, base = this.y;
      const vals = pts.map(p => p.v);
      const max = Math.max(...vals), min = Math.min(...vals), range = (max - min) || 1;
      const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
      const xs = p => x0 + (t1 === t0 ? w / 2 : ((p.t - t0) / (t1 - t0)) * w);
      const xy = pts.map(p => [xs(p), base + 5 + ((p.v - min) / range) * (h - 10)]);
      this.rect(x0, base, w, 0.6, PDF_COLORS.line);
      for (let i = 1; i < xy.length; i++) {
        const c = xy[i][1] >= xy[i - 1][1] ? PDF_COLORS.mint : PDF_COLORS.coral;
        this.stream += `q ${this.color(c)} RG 2 w 1 J ${xy[i - 1][0].toFixed(2)} ${xy[i - 1][1].toFixed(2)} m ${xy[i][0].toFixed(2)} ${xy[i][1].toFixed(2)} l S Q\n`;
      }
      xy.forEach(p => this.rect(p[0] - 2.2, p[1] - 2.2, 4.4, 4.4, PDF_COLORS.navy));
      const d = t => new Date(t).toLocaleDateString("en-NZ", { day: "numeric", month: "short", year: "numeric", timeZone: "Pacific/Auckland" });
      this.text(d(t0), x0, base - 10, 8, { color: PDF_COLORS.muted });
      this.text(d(t1), x0 + w, base - 10, 8, { color: PDF_COLORS.muted, align: "right" });
      const tx = x0 + w + 24;
      this.text("Earliest shown", tx, base + h - 12, 8.5, { color: PDF_COLORS.muted });
      this.text(fmtMoney(vals[0]), tx, base + h - 25, 11, { bold: true, color: PDF_COLORS.navy });
      this.text("Now", tx, base + h - 44, 8.5, { color: PDF_COLORS.muted });
      this.text(fmtMoney(vals[vals.length - 1]), tx, base + h - 57, 11, { bold: true, color: PDF_COLORS.navy });
      this.y -= 14;
    },
    // A label/value row with the value hard right — used for every table
    // in the report, which keeps the whole document on one grid.
    row(label, value, opts) {
      opts = opts || {};
      const indent = opts.indent || 0;
      const hasValue = value !== undefined && value !== null && value !== "";
      const labelWidth = PDF_CONTENT_W - indent - (hasValue ? pdfTextWidth(value, 10, opts.bold) + 20 : 0);
      const lines = pdfWrapText(label, 10, labelWidth, opts.bold);
      this.need(19 + (lines.length - 1) * 14);
      this.y -= 14;
      lines.forEach((text, i) => this.text(text, PDF_MARGIN + indent, this.y - i * 14, 10, { bold: !!opts.bold, color: opts.color || PDF_COLORS.ink }));
      if (hasValue) {
        this.text(value, PDF_PAGE_W - PDF_MARGIN, this.y, 10, { bold: !!opts.bold, align: "right", color: opts.color || PDF_COLORS.ink });
      }
      this.y -= 4 + (lines.length - 1) * 14;
      if (opts.rule) this.rect(PDF_MARGIN, this.y + 2, PDF_CONTENT_W, 0.6, PDF_COLORS.line);
    },
    // Horizontal bar with its label and amount, mirroring .rpt-bar-row.
    bar(label, amount, max, colorName) {
      const labelW = 150, amountW = 74;
      const lines = pdfWrapText(label, 9.5, labelW - 4);
      const extra = (lines.length - 1) * 12;
      this.need(24 + extra);
      this.y -= 15;
      const trackX = PDF_MARGIN + labelW + 8;
      const trackW = PDF_CONTENT_W - labelW - amountW - 16;
      lines.forEach((text, i) => this.text(text, PDF_MARGIN, this.y - i * 12, 9.5, { color: PDF_COLORS.ink }));
      this.rect(trackX, this.y - 2, trackW, 8, PDF_COLORS.line);
      const pct = max > 0 ? Math.max(0.01, Math.min(1, Math.abs(amount) / max)) : 0;
      this.rect(trackX, this.y - 2, trackW * pct, 8, amount < 0 ? PDF_COLORS.coral : (PDF_COLORS[colorName] || PDF_COLORS.gold));
      this.text(fmtMoney(amount), PDF_PAGE_W - PDF_MARGIN, this.y, 9.5, { align: "right", bold: true });
      this.y -= 5 + extra;
    },
    // Four summary tiles across the top, same figures as the on-screen chips.
    chips(items) {
      this.need(62);
      this.y -= 54;
      const gap = 10;
      const w = (PDF_CONTENT_W - gap * (items.length - 1)) / items.length;
      items.forEach((it, i) => {
        const x = PDF_MARGIN + i * (w + gap);
        this.rect(x, this.y, w, 50, [0.965, 0.973, 0.988]);
        this.rect(x, this.y, w, 2.5, PDF_COLORS[it.color] || PDF_COLORS.navy);
        this.text(it.label.toUpperCase(), x + 9, this.y + 34, 6.8, { bold: true, color: PDF_COLORS.muted });
        const valueSize = Math.min(13, (w - 18) * 0.94 / Math.max(1, pdfTextWidth(it.value, 1, true)));
        this.text(it.value, x + 9, this.y + 17, valueSize, { bold: true, color: PDF_COLORS.navy });
        if (it.sub) this.text(it.sub, x + 9, this.y + 7, 7.2, { color: PDF_COLORS.muted });
      });
      this.y -= 6;
    },
    titleBlock(title, subtitle, meta) {
      this._startPage();
      this.rect(0, PDF_PAGE_H - 92, PDF_PAGE_W, 92, PDF_COLORS.navy);
      this.text("29 World™", PDF_MARGIN, PDF_PAGE_H - 36, 11, { bold: true, color: PDF_COLORS.gold });
      const titleSize = Math.min(19, PDF_CONTENT_W * 0.94 / Math.max(1, pdfTextWidth(title, 1, true)));
      this.text(title, PDF_MARGIN, PDF_PAGE_H - 60, titleSize, { bold: true, color: PDF_COLORS.white });
      if (subtitle) this.text(subtitle, PDF_MARGIN, PDF_PAGE_H - 78, 9.5, { color: [0.78, 0.82, 0.89] });
      if (meta) this.text(meta, PDF_PAGE_W - PDF_MARGIN, PDF_PAGE_H - 36, 8.5, { align: "right", color: [0.78, 0.82, 0.89] });
      this.y = PDF_PAGE_H - 112;
    },

    /* ---- serialise ---- */
    build() {
      if (this.stream) { this.pages.push(this.stream); this.stream = ""; }
      if (!this.pages.length) this.pages.push("");

      const objects = [];
      const pageCount = this.pages.length;
      // 1 catalog, 2 pages, 3/4 fonts, then (page, content) per page.
      const firstPageObj = 5;
      const kids = [];
      for (let i = 0; i < pageCount; i++) kids.push(`${firstPageObj + i * 2} 0 R`);

      objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
      objects[2] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pageCount} >>`;
      objects[3] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding ${PDF_ENCODING} >>`;
      objects[4] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding ${PDF_ENCODING} >>`;

      this.pages.forEach((content, i) => {
        const pageObj = firstPageObj + i * 2;
        const contentObj = pageObj + 1;
        // Page number, added here so it lands on every page including ones
        // created mid-section by an automatic break.
        const numbered = content +
          `BT ${this.color(PDF_COLORS.muted)} rg /F1 8 Tf ${(PDF_PAGE_W / 2 - 20).toFixed(2)} ${(PDF_MARGIN - 12).toFixed(2)} Td (Page ${i + 1} of ${pageCount}) Tj ET\n`;
        objects[pageObj] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PDF_PAGE_W} ${PDF_PAGE_H}] ` +
          `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObj} 0 R >>`;
        objects[contentObj] = `<< /Length ${numbered.length} >>\nstream\n${numbered}endstream`;
      });

      let out = "%PDF-1.4\n";
      const offsets = [];
      for (let i = 1; i < objects.length; i++) {
        offsets[i] = out.length;
        out += `${i} 0 obj\n${objects[i]}\nendobj\n`;
      }
      const xrefAt = out.length;
      out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
      for (let i = 1; i < objects.length; i++) {
        out += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
      }
      out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
      return out;
    }
  };
}

function pdfSave(doc, filename) {
  const str = doc.build();
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i) & 0xff;
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function pdfSafeName(str) {
  return String(str || "report").replace(/[^\w\- ]+/g, "").replace(/\s+/g, "-").slice(0, 60) || "report";
}

/* ---------------- Report layouts ---------------- */
// A report keeps each breakdown as { category: amount }. The bars want a
// list, biggest first — passing the object straight in used to leave every
// bar section of the PDF empty.
function pdfEntries(map) {
  if (Array.isArray(map)) return map;
  return Object.entries(map && typeof map === "object" ? map : {})
    .map(([category, amount]) => ({ category, amount: Number(amount) || 0 }))
    .filter(e => Number.isFinite(e.amount) && e.amount !== 0)
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
}
function pdfBarsSection(doc, title, map, colorName, total) {
  const list = pdfEntries(map);
  const firstHeight = list.length ? 24 + (pdfWrapText(list[0].category, 9.5, 146).length - 1) * 12 : 16;
  doc.heading(`${title}  ${fmtMoney(total || 0)}`, firstHeight);
  if (!list.length) { doc.para("Nothing here yet."); return; }
  const max = Math.max(...list.map(e => Math.abs(e.amount)));
  list.forEach(e => doc.bar(e.category, e.amount, max, colorName));
}

// The same sections, in the same order, as the printed report card
// (studentReportHTML in reports.js). The net worth trend is the figure noted
// every 3 days (see netWorthSeries in data-money.js), ending with right now.
// Like the report page's default view, it shows the last month.
function pdfStudentReport(doc, s, report) {
  doc.para(reportAccountingNote(s));
  const savedLabel = s.accountingVersion === 2 ? "Net saved & invested" : "Deposited & invested (legacy)";
  const trendPts = netWorthMonthPoints(netWorthSeries(s, report.periodEnd));
  doc.heading("Net worth over time (last month)", trendPts.length < 2 ? 36 : 100);
  if (trendPts.length < 2) doc.para("Net worth is noted every 3 days - the trend will appear here once it has been noted a couple of times.");
  else doc.trend(trendPts);
  doc.chips([
    { label: "Net worth", value: fmtMoney(s.netWorth), color: "navy" },
    { label: "Savings rate", value: Number.isFinite(s.savingsRate) ? s.savingsRate + "%" : "-", color: "mint" },
    { label: "Income this month", value: fmtMoney(s.incomeTotal), color: "gold" },
    { label: "Biggest expense", value: s.topExpenseCategory ? s.topExpenseCategory.category : "-",
      sub: s.topExpenseCategory ? fmtMoney(s.topExpenseCategory.amount) : "", color: "coral" }
  ]);

  if (s.crisisEvents?.length) {
    doc.heading("Classroom crises this month");
    s.crisisEvents.forEach(e => doc.para(e.day + "  " + e.name + " - " + e.summary));
  }
  doc.heading("Net worth breakdown");
  doc.row("Cash balance", fmtMoney(s.balance), { rule: true });
  doc.row("Savings account", fmtMoney(s.savings), { rule: true });
  doc.row("Term deposits", fmtMoney(s.termDeposits), { rule: true });
  if (s.kiwiSaver) doc.row("KiwiSaver", fmtMoney(s.kiwiSaver), { rule: true });
  if (s.gamblingBalance) doc.row("Gambling account", fmtMoney(s.gamblingBalance), { rule: true });
  doc.row("Stock portfolio", fmtMoney(s.invested), { rule: true });
  doc.row("Property", fmtMoney(s.propertyValue), { rule: true });
  doc.row("Vehicles", fmtMoney(s.vehicleValue), { rule: true });
  doc.row("Store items", fmtMoney(s.storeValue), { rule: true });
  doc.row("Owed (loans, mortgage and credit card)", (s.owed > 0 ? "-" : "") + fmtMoney(s.owed), { rule: true, color: PDF_COLORS.coral });
  doc.row("Net worth", fmtMoney(s.netWorth), { bold: true });

  pdfBarsSection(doc, "Income this month", s.income, "gold", s.incomeTotal);
  pdfBarsSection(doc, savedLabel + " this month", s.saved, "mint", s.savedTotal);
  if (s.borrowedTotal) {
    doc.para(`Also borrowed ${fmtMoney(s.borrowedTotal)} in new loans this month (not counted as income).`);
  }
  pdfBarsSection(doc, "Spent this month", s.spent, "coral", s.spentTotal);

  if (s.returnedTotal) pdfBarsSection(doc, "Returned money & sale proceeds this month", s.returned, "gold", s.returnedTotal);
  doc.heading("Entire history");
  doc.para(typeof REPORT_LIFETIME_NOTE === "string" ? REPORT_LIFETIME_NOTE : "Everything since the account was made, or since the class was last restarted.");
  pdfBarsSection(doc, "All-time income", s.lifetimeIncome, "gold", s.lifetimeIncomeTotal);
  pdfBarsSection(doc, "All-time " + savedLabel.toLowerCase(), s.lifetimeSaved, "mint", s.lifetimeSavedTotal);
  if (s.lifetimeBorrowedTotal) {
    doc.para(`Also borrowed ${fmtMoney(s.lifetimeBorrowedTotal)} in loans in total (not counted as income).`);
  }
  pdfBarsSection(doc, "All-time spent", s.lifetimeSpent, "coral", s.lifetimeSpentTotal);
  if (s.lifetimeReturnedTotal) pdfBarsSection(doc, "All-time returned money & sale proceeds", s.lifetimeReturned, "gold", s.lifetimeReturnedTotal);

  doc.heading("Loan history");
  if (!s.loans || !s.loans.length) {
    doc.para("No loans taken.");
  } else {
    doc.row("Taken / amount / rate / term", "Status", { bold: true, rule: true, color: PDF_COLORS.muted });
    s.loans.forEach(l => {
      const left = `${l.takenDate || "-"}   ${fmtMoney(l.principal)}   ` + (l.kind === "student"
        ? "Student loan, 0%, income-based"
        : `${l.rate}%/wk   ${l.termWeeks} wk   due ${l.dueDate || "-"}`);
      const status = l.status === "active"
        ? `Active - ${fmtMoney(l.owed)} owed`
        : (typeof l.onTime !== "boolean" ? "Paid off" : l.onTime ? "Paid off on time" : "Paid off late");
      doc.row(left, status, { rule: true });
    });
  }
}

function downloadStudentReportPDF(s, report) {
  const doc = pdfDoc();
  doc.titleBlock(
    s.name || "Report card",
    `Report card - covers ${fmtRange(report.periodStart, report.periodEnd)}`,
    "Generated " + nowStr()
  );
  pdfStudentReport(doc, s, report);
  pdfSave(doc, `report-card-${pdfSafeName(s.name)}.pdf`);
}

function downloadClassReportPDF(report, className) {
  const doc = pdfDoc();
  doc.titleBlock(
    className || "Class report",
    `Class report card - covers ${fmtRange(report.periodStart, report.periodEnd)}`,
    "Generated " + nowStr()
  );

  const students = (report.students || []).slice().sort((a, b) => b.netWorth - a.netWorth);
  const coverage = reportCoverageNote(report);
  if (coverage) doc.para(coverage);
  if (!students.length) {
    doc.heading("Students");
    doc.para(coverage ? "No student records are available to show." : "No students in this class yet.");
    pdfSave(doc, `class-report-${pdfSafeName(className)}.pdf`);
    return;
  }

  const totalNet = students.reduce((t, s) => t + s.netWorth, 0);
  const rated = students.filter(s => Number.isFinite(s.savingsRate));
  doc.chips([
    { label: "Students", value: String(students.length), color: "navy" },
    { label: "Total net worth", value: fmtMoney(totalNet), color: "gold" },
    { label: "Average net worth", value: fmtMoney(Math.round((totalNet / students.length) * 100) / 100), color: "mint" },
    { label: "Average savings rate",
      value: rated.length ? Math.round(rated.reduce((t, s) => t + s.savingsRate, 0) / rated.length) + "%" : "-",
      color: "coral" }
  ]);

  doc.heading("Class summary");
  doc.row("Student", "Net worth", { bold: true, rule: true, color: PDF_COLORS.muted });
  students.forEach(s => {
    const detail = `${s.name}   (savings rate ${Number.isFinite(s.savingsRate) ? s.savingsRate + "%" : "-"}` +
      `${s.topExpenseCategory ? ", top spend " + s.topExpenseCategory.category : ""})`;
    doc.row(detail, fmtMoney(s.netWorth), { rule: true });
  });

  // One full page per student after the summary, so the class PDF is a
  // complete set of report cards rather than just a league table.
  students.forEach(s => {
    doc._startPage();
    const nameSize = Math.min(16, PDF_CONTENT_W * 0.94 / Math.max(1, pdfTextWidth(s.name, 1, true)));
    doc.text(s.name, PDF_MARGIN, PDF_PAGE_H - PDF_MARGIN - 6, nameSize, { bold: true, color: PDF_COLORS.navy });
    doc.y = PDF_PAGE_H - PDF_MARGIN - 26;
    pdfStudentReport(doc, s, report);
  });

  pdfSave(doc, `class-report-${pdfSafeName(className)}.pdf`);
}
