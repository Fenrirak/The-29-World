// The class length picker also runs on the login page before the template is downloaded.
const T29_BASE_TEMPLATE_TERM_OPTIONS = [
  { terms: 1, label: "1 term", weeks: 10 },
  { terms: 2, label: "2 terms", weeks: 20 },
  { terms: 4, label: "4 terms (full year)", weeks: 40 }
];

function updateBaseTemplateTermPicker(select, enabled) {
  if (!select.options.length) {
    for (const { terms, label, weeks } of T29_BASE_TEMPLATE_TERM_OPTIONS) {
      select.add(new Option(`${label} · about ${weeks} weeks`, terms));
    }
  }
  select.disabled = !enabled;
  select.parentElement.classList.toggle("hidden", !enabled);
}
