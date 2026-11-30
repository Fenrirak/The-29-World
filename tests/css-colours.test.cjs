const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const hexColour = /(?<![\w-])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?![\w-])/i;
const ignored = /\/\*[\s\S]*?\*\/|url\((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^)])*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gi;

function hexDeclarations(css, firstLine) {
  const source = css.replace(ignored, value => value.replace(/[^\r\n]/g, " "));
  const rules = [];
  const violations = [];
  let previous = 0;

  for (const { 0: delimiter, index } of source.matchAll(/[{}]/g)) {
    const part = source.slice(previous, index);
    if (delimiter === "{") {
      rules.push(part.trim());
    } else {
      const selector = rules.pop();
      const print = rules.some(rule => /^@media\s+print\b/i.test(rule));
      const palette = selector === ":root" || selector === "html.dark-mode";
      if (selector && !selector.startsWith("@") && !print) {
        for (const declaration of part.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)) {
          const [, property, value] = declaration;
          if (!hexColour.test(value)) continue;
          if (palette && property.startsWith("--")) continue;
          if (/^(?:-webkit-)?mask(?:-image)?$/i.test(property) && /\bgradient\(/i.test(value)) continue;
          const line = firstLine + source.slice(0, previous + declaration.index).split("\n").length - 1;
          violations.push(`${line} ${declaration[0].trim()}`);
        }
      }
    }
    previous = index + 1;
  }
  return violations;
}

test("the colour guard distinguishes declarations from palette tokens, print, masks and selectors", () => {
  const css = `:root{--chalk:#fff}
    @media screen{html.dark-mode{--chalk:#eee}}
    @media print{body{color:#000}}
    #abc{color:var(--chalk);background:url("img.svg#fff");mask:linear-gradient(#000,#0000)}
    .example{--tint:#aabbccdd;color:var(--ink,#abcd);content:"#bcd"}`;
  assert.deepEqual(hexDeclarations(css, 1), ["5 --tint:#aabbccdd", "5 color:var(--ink,#abcd)"]);
});

test("site CSS uses colour tokens in rules", () => {
  const violations = [];
  for (const file of fs.readdirSync(root).filter(file => /\.(css|html|js)$/.test(file))) {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    const record = (css, index) => {
      const firstLine = source.slice(0, index).split("\n").length;
      for (const location of hexDeclarations(css, firstLine)) violations.push(`${file}:${location}`);
    };

    if (file.endsWith(".css")) {
      record(source, 0);
      continue;
    }
    for (const block of source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      record(block[1], block.index + block[0].indexOf(">") + 1);
    }
    for (const attribute of source.matchAll(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/gi)) {
      record(`element{${attribute[2]}}`, attribute.index);
    }
    if (file.endsWith(".js")) {
      for (const block of source.matchAll(/\.textContent\s*=\s*`((?:\\.|[^`\\])*)`/g)) {
        record(block[1], block.index + block[0].indexOf("`") + 1);
      }
    }
  }
  assert.deepEqual(violations, [], "Move these hex colours to palette tokens");
});
