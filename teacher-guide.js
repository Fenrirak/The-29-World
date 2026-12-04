const GUIDE_VIDEOS = {
  // Add one recording per module, e.g. bank: "guides/bank.mp4".
  // Events uses the class-settings key "bigevents".
};

const TEACHER_START = {
  bank: {
    title: "Teach saving and interest",
    setup: "In Savings & interest, set a savings rate and decide when to pay it.",
    activity: "Have students move some cash into Savings. Ask them to predict the interest and find it in Bank after the payout.",
    action: ["Savings & interest", "hSavingsSet"],
    tip: ['label[for="bsRate"]', "Savings interest rate", "The rate applies each time interest is paid. At 1%, a $100 balance earns $1 per payout before tax.", "#savingsSettingsCard"]
  },
  budget: {
    title: "Plan one week of spending",
    setup: "Open the weekly overview and find Coming in, Bills, and Safe now.",
    activity: "Ask students to add one planned expense in Edit my days and explain what it changes in their weekly plan.",
    action: ["Weekly overview", "hBudgetTeacher"],
    tip: ["#hBudgetTeacher", "Safe now", "An estimate of what a student can safely spend today after allowing for upcoming bills. They may need to move money into their main account first."]
  },
  termdeposit: {
    title: "Compare saving now with spending later",
    setup: "Add one plan with a minimum students can afford and a term that ends during your unit.",
    activity: "Have students compare what they would get at maturity with what they would receive if they withdrew early.",
    action: ["Add a term deposit plan", "hAdd"],
    tip: ['label[for="tFee"], label[for="eFee"]', "Early withdrawal fee", "This percentage is taken from the original deposit if students withdraw early. They also give up the interest."]
  },
  kiwisaver: {
    title: "Trace retirement savings through payday",
    setup: "Check that KiwiSaver is on and arrange a payday for students who have jobs.",
    activity: "Ask students to use their payslip and KiwiSaver balance to find their own contribution and their employer’s contribution.",
    action: ["KiwiSaver settings", "hSettings"],
    tip: ['label[for="ksHomeKeep"]', "Amount that has to stay in", "A first-home withdrawal leaves at least this much in the student’s KiwiSaver. The waiting period also applies."]
  },
  loan: {
    title: "Compare money borrowed with money owed",
    setup: "Set one small loan range with a weekly rate and a due date students can reach during the unit.",
    activity: "Ask students to preview a loan and explain the difference between the cash they receive and the balance they owe.",
    action: ["Loan settings", "hSettings"],
    tip: ['label[for="tierRate"]', "Compounding loan interest", "The first interest charge is added when a student borrows. Later charges are based on the unpaid balance, including any interest still owed."]
  },
  market: {
    title: "Follow the price of one share",
    setup: "Open one classroom company with an affordable share price and enough shares for the class.",
    activity: "Have students buy one share. Run a market day and ask how their holding changed in value.",
    action: ["Open a new company", "hOpen"],
    tip: ['label[for="coShares"]', "Total shares available", "This is the total number the class can own. For example, enter at least 30 shares if each of 30 students should be able to buy one."]
  },
  store: {
    title: "Price one classroom reward",
    setup: "Add a reward with a clear description, a price, and a purchase limit.",
    activity: "Ask students what buying it would leave in their budget, then compare the price with the amount they could sell it back for.",
    action: ["Add an item", "hAdd"],
    tip: ['label[for="iLimit"]', "Limit per student", "This counts how many of this item the student has bought over time. A sell-back does not reset the count."]
  },
  marketplace: {
    title: "Practise one trade between classmates",
    setup: "Open the Trade Centre for Store items and require approval for the first lesson.",
    activity: "Have a student list an item they own. After you approve the listing, compare the asking price, sale price, and what the seller keeps.",
    action: ["Trade Centre settings", "hSettings"],
    tip: ['label[for="mpFee"]', "Market fee", "The fee comes out of the seller’s proceeds. On a $20 sale with a 5% fee, the buyer pays $20 and the seller gets $19."]
  },
  jobs: {
    title: "Set up the first payday",
    setup: "Set a payday and create one role with a starting wage and a clear way to log work.",
    activity: "After payday, have students open their payslip and explain how gross pay becomes take-home pay.",
    action: ["Create new job", "addJobCard"],
    tip: ['label[for="addJobAutoWeeks"], label[for="editJobAutoWeeks"]', "Automatic promotion", "Students can move up to the next tier after the number of weeks you set, if the job has another tier."]
  },
  transport: {
    title: "Compare fares with owning a vehicle",
    setup: "Set a weekly public transport fee and list one affordable bike with its running cost and fare reduction.",
    activity: "Ask students to compare a few weeks of fares with the cost of buying and running the bike.",
    action: ["Add a vehicle", "hAdd"],
    tip: ['label[for="hPublicOffset"]', "Public transport fee reduction", "A 50% reduction cuts a $10 weekly fare to $5. The vehicle’s own weekly running cost is separate."]
  },
  property: {
    title: "Teach renting with one school rental",
    setup: "Add an affordable room. Check the weekly rent, collection day, and minimum lease.",
    activity: "Ask students to use Budget to work out what they would have left after paying rent.",
    action: ["School rentals", "hSchoolRentals", '#teacherTabs [data-tab="school"]'],
    tip: ['label[for="npcMinWeeks"]', "Minimum lease", "How many weeks the student must keep the rental before they can move out."]
  },
  insurance: {
    title: "Match insurance to one risk",
    setup: "Add a plan that covers an incident your class could encounter in Events.",
    activity: "Give students a sample incident and ask whether it is covered and how much they would pay themselves.",
    action: ["Add an insurance plan", "hAdd"],
    tip: ['label[for="pExcess"]', "Excess", "The part of a covered loss the student pays. For a $40 covered cost with a $10 excess, insurance pays $30."]
  },
  tax: {
    title: "Predict the price after tax",
    setup: "Choose one purchase tax to demonstrate, such as the rate on property purchases.",
    activity: "Have students calculate the total for a sample purchase, then check the price in Property or Transport.",
    action: ["Tax rates", "hRates"],
    tip: ["#hWageBrackets", "Marginal tax brackets", "If the first $70 is taxed at 5% and the next dollars at 12%, an $80 wage incurs $3.50 plus $1.20 in tax."]
  },
  bigevents: {
    title: "Show how an unexpected cost affects a budget",
    setup: "Add a small fixed-cost random event. Choose a cost students can absorb.",
    activity: "When a student receives it, have them find the charge in Bank and explain how they would adjust their plan.",
    action: ["Add a random event", "eventFold", "#tabRandom"],
    tip: ['label[for="evAmountMode"]', "Fixed or percentage amount", "A fixed amount is a set number of classroom dollars. A percentage is calculated from the value you choose, such as wages or the value of a vehicle."]
  },
  life: {
    title: "Show how an allowance changes a budget",
    setup: "Create a small recurring allowance, choose when it is paid, and assign it to a student.",
    activity: "Have the student find the award in Life and trace the next payment in Bank.",
    action: ["Create a family event", "hAdd"],
    tip: ['label[for="liAllowanceFrequency"]', "Allowance frequency", "Sets when the recurring payment arrives. The one-time cash bonus is paid separately when the event is given."]
  },
  gambling: {
    title: "Use classroom results to discuss chance",
    setup: "The module starts off. For an optional probability lesson, review the Account controls and set a small daily buy-in limit before enabling it.",
    activity: "Use fictional balances to compare total wins and losses across a series of recorded outcomes.",
    action: ["Account settings", "hAccountSettings", "#modeBtnAccount"],
    tip: ['label[for="gDailyWinLimit"]', "Daily winning limit", "This checks net winnings after losses across Roulette and Blackjack. The buy-in limit separately caps how much cash students can move into chips."]
  },
  quizzes: {
    title: "Check understanding with a practice quiz",
    setup: "Add a short quiz and leave the module field empty for practice.",
    activity: "Have students answer after a lesson, then check Class results to see who may need another example.",
    action: ["Add a quiz", "builderCard"],
    tip: ['label[for="qModule"]', "Quiz unlocks", "An active quiz attached to a module keeps that module locked for students until they pass. A practice quiz leaves access as it is."]
  },
  reports: {
    title: "Find one talking point in a student report",
    setup: "Open the class report and choose a period when more than one is available.",
    activity: "Open a student report and use its biggest expense or savings rate to start a conversation about their next decision.",
    action: ["Go to class report", "hPeriod"],
    tip: ["#hPeriod", "Report periods", "The current report updates as students use the simulation. When past reports are available, use Report period to revisit a saved month."]
  },
  worksheets: {
    title: "Prepare a worksheet for your next lesson",
    setup: "Choose the module you will teach and open a worksheet. Adjust its questions if needed.",
    activity: "Preview the student copy, then print it and use the separate answer key to lead the discussion.",
    action: ["Go to worksheet modules", "wsRail"],
    tip: ['#wsToolbar [data-act="print-key"]', "Print answer key", "Prints a separate teacher copy with answers. Use Print worksheet for the student copy.", "#wsToolbar"]
  },
  teacher: {
    title: "Get students ready for their first lesson",
    setup: "Check the welcome grant in Class settings, then add students or share the class code.",
    activity: "Have students open Bank and find their starting balance before making their first transaction.",
    action: ["Go to Class settings", "hSettings"],
    tip: ["#hWelcome", "Welcome grant", "If you change the grant, existing students keep their balances. You can also choose a different grant when adding a batch of students."]
  },
  "teacher-home": {
    title: "Set up your first class",
    setup: "Choose Create a new class and use the base template for a ready-made economy you can edit.",
    activity: "Open the class Dashboard to check its settings and get students ready to join.",
    action: ["Go to classes", "classGrid"],
    tip: ["#newClassModalTitle", "Class templates", "The base template comes with sample settings and listings. Copying a class reuses its settings and starts fresh with students, balances, and activity."]
  }
};

function mountStartHere(key, topbar) {
  const info = TEACHER_START[key];
  const main = document.querySelector("main");
  const heading = main?.querySelector("h1");
  if (!info || !heading) return;

  const start = document.createElement("details");
  start.id = "teacherStart";
  start.className = "th-start no-print";
  start.innerHTML = `
    <summary class="th-summary">
      <span class="th-book" aria-hidden="true"></span>
      <span class="th-summary-copy"><span class="th-label">Start here</span><strong></strong></span>
      <span class="th-chevron" aria-hidden="true"></span>
    </summary>
    <div class="th-body">
      <p class="th-setup"></p>
      <p class="th-activity"><strong>Try it with students</strong><span></span></p>
      <button type="button" class="th-jump"><span></span><span aria-hidden="true">→</span></button>
      <p class="th-status" role="status"></p>
    </div>`;
  start.querySelector(".th-book").innerHTML = typeof window.icon === "function" ? window.icon("mortarboard", 22) : "";
  start.querySelector(".th-summary strong").textContent = info.title;
  start.querySelector(".th-setup").textContent = info.setup;
  start.querySelector(".th-activity span").textContent = info.activity;
  const [action, targetId, tabSelector] = info.action;
  const jump = start.querySelector(".th-jump");
  const status = start.querySelector(".th-status");
  jump.firstElementChild.textContent = action;
  jump.addEventListener("click", () => {
    const tab = tabSelector && document.querySelector(tabSelector);
    if (tab?.getClientRects().length && tab.getAttribute("aria-selected") !== "true"
      && !tab.classList.contains("active")) tab.click();
    const target = document.getElementById(targetId);
    if (!target?.getClientRects().length) {
      status.textContent = "This section isn’t ready yet. Try again once the page finishes loading.";
      return;
    }
    status.textContent = "";
    if (target instanceof HTMLDetailsElement) target.open = true;
    const focusTarget = target.querySelector(":scope > summary") || target;
    if (focusTarget.tabIndex < 0) focusTarget.tabIndex = -1;
    focusTarget.focus({ preventScroll: true });
    window.t29Jump(targetId);
  });

  const storageKey = "t29-start-here:" + key;
  start.open = !matchMedia("(max-width: 640px)").matches;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) start.open = saved === "open";
  } catch { /* Use the default if storage is blocked. */ }
  let lastOpen = start.open;
  start.addEventListener("toggle", () => {
    if (start.open === lastOpen) return;
    lastOpen = start.open;
    try { localStorage.setItem(storageKey, start.open ? "open" : "closed"); } catch { /* Still works for this visit. */ }
  });

  // Some titles sit in a page header with their own toolbar or subtitle.
  let after = heading;
  while (after.parentElement !== main) after = after.parentElement;
  if (after.nextElementSibling?.matches("#pageIntro, p:first-of-type")) after = after.nextElementSibling;
  after.after(start);
  installTeacherTips(info.tip, topbar);
}

function installTeacherTips([selector, label, message, watch], topbar) {
  let tipNumber = 0;
  let active;

  function close() {
    if (!active) return;
    const { button, tip } = active;
    active = null;
    button.setAttribute("aria-expanded", "false");
    if (tip.hasAttribute("popover")) {
      if (tip.isConnected) tip.hidePopover();
    } else {
      tip.hidden = true;
    }
  }

  function position() {
    if (!active || !active.tip.hasAttribute("popover")) return;
    const { button, tip } = active;
    const anchor = button.getBoundingClientRect();
    const bar = topbar.getBoundingClientRect();
    const headerBottom = bar.left < anchor.right && bar.right > anchor.left ? Math.max(0, bar.bottom) : 0;
    if (!anchor.width || anchor.bottom <= headerBottom || anchor.top >= innerHeight) return close();
    const gap = 8;
    const maxLeft = document.documentElement.clientWidth - tip.offsetWidth - gap;
    const below = anchor.bottom + gap;
    const above = anchor.top - tip.offsetHeight - gap;
    tip.style.left = Math.max(gap, Math.min(anchor.left, maxLeft)) + "px";
    tip.style.top = (below + tip.offsetHeight <= innerHeight - gap
      ? below : Math.max(headerBottom + gap, Math.min(above, innerHeight - tip.offsetHeight - gap))) + "px";
  }

  function addTips() {
    if (active && !active.button.isConnected) close();
    document.querySelectorAll(selector).forEach(field => {
      if (field.parentElement.classList.contains("th-field")) return;
      const row = document.createElement("div");
      row.className = "th-field";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "th-tip-button no-print";
      button.innerHTML = '<span aria-hidden="true">?</span>';
      button.setAttribute("aria-label", "About " + label);
      button.setAttribute("aria-expanded", "false");
      const tip = document.createElement("span");
      tip.className = "th-tip no-print";
      tip.id = "teacher-tip-" + ++tipNumber;
      tip.setAttribute("role", "tooltip");
      tip.textContent = message;
      button.setAttribute("aria-controls", tip.id);
      button.setAttribute("aria-describedby", tip.id);

      const floating = typeof tip.showPopover === "function";
      if (floating) tip.setAttribute("popover", "manual");
      else tip.hidden = true;
      button.addEventListener("click", () => {
        const wasOpen = active?.tip === tip;
        close();
        if (wasOpen) return;
        active = { button, tip };
        button.setAttribute("aria-expanded", "true");
        if (floating) tip.showPopover();
        else tip.hidden = false;
        button.focus({ preventScroll: true });
        position();
      });
      button.addEventListener("keydown", event => {
        if (event.key === "Escape" && active?.tip === tip) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      });
      button.addEventListener("blur", event => {
        if (active?.tip === tip && event.relatedTarget && !row.contains(event.relatedTarget)) close();
      });
      field.before(row);
      row.append(field, button, tip);
    });
  }

  addTips();
  const host = watch && document.querySelector(watch);
  if (host) new MutationObserver(addTips).observe(host, { childList: true, subtree: true });
  window.addEventListener("resize", position);
  window.addEventListener("scroll", position, true);
  document.addEventListener("pointerdown", event => {
    if (active && !active.button.contains(event.target) && !active.tip.contains(event.target)) close();
  });
}

export function mountTeacherGuide(key, label) {
  if (document.getElementById("teacherGuide")) return;
  const topbar = document.querySelector(".topbar");
  if (!topbar) return;

  const guide = document.createElement("aside");
  guide.id = "teacherGuide";
  guide.hidden = true;
  guide.setAttribute("aria-label", label + " tutorial");
  guide.innerHTML = `
    <button class="tg-handle" type="button" aria-expanded="false" aria-controls="tgPanel"
      title="Pull down or click to open the guide">
      <span aria-hidden="true" class="tg-film"></span> Guide
      <span aria-hidden="true" class="tg-flap">Pull</span>
    </button>
    <section id="tgPanel" aria-labelledby="tgTitle" hidden>
      <header class="tg-heading"><h2 id="tgTitle"></h2>
        <button type="button" class="tg-close" aria-label="Close guide">&times;</button>
      </header>
      <div class="tg-stage"></div>
    </section>`;
  const handle = guide.querySelector(".tg-handle");
  const panel = guide.querySelector("#tgPanel");
  const stage = guide.querySelector(".tg-stage");
  const close = guide.querySelector(".tg-close");
  handle.setAttribute("aria-label", "Open " + label + " guide");
  guide.querySelector("#tgTitle").textContent = label + " guide";

  document.body.append(guide);
  let stylesheet, retriedStyles = false;
  function loadStyles() {
    if (stylesheet) return;
    stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = "teacher-guide.css?v=37cf5554";
    stylesheet.onload = () => {
      window.removeEventListener("online", loadStyles);
      guide.hidden = false;
      mountStartHere(key, topbar);
    };
    stylesheet.onerror = () => {
      stylesheet.remove();
      stylesheet = null;
      window.addEventListener("online", loadStyles);
      if (!retriedStyles) {
        retriedStyles = true;
        setTimeout(loadStyles, 500);
      }
    };
    document.head.append(stylesheet);
  }
  loadStyles();

  // A wrapped top bar may change height after its icons or notification bell load.
  function position() {
    guide.style.setProperty("--tg-bar", topbar.offsetHeight + "px");
  }
  position();
  new ResizeObserver(position).observe(topbar);

  const source = GUIDE_VIDEOS[key];
  let video;
  function prepareStage() {
    if (!source) {
      stage.innerHTML = `<div class="tg-preview">
        <strong>Guide Video Coming Soon</strong>
      </div>`;
      return;
    }
    video = document.createElement("video");
    video.playsInline = true;
    video.preload = "metadata";
    video.setAttribute("aria-label", label + " tutorial video");
    video.addEventListener("error", () => {
      const message = document.createElement("p");
      message.className = "tg-error";
      message.setAttribute("role", "status");
      message.textContent = "This guide couldn’t load. Close and reopen it to try again.";
      stage.replaceChildren(message);
    }, { once: true });
    const play = document.createElement("button");
    play.type = "button";
    play.className = "tg-play";
    play.setAttribute("aria-label", "Play " + label + " guide");
    play.innerHTML = '<span aria-hidden="true">&#9654;</span> Play guide';
    play.addEventListener("click", () => {
      video.play().catch(() => { /* Native controls also allow a retry. */ });
      video.controls = true;
      play.remove();
      video.focus({ preventScroll: true });
    });
    stage.replaceChildren(video, play);
    video.src = source;
  }

  function openGuide() {
    if (!panel.hidden) return;
    if (!stage.firstChild || video?.error) prepareStage();
    handle.setAttribute("aria-expanded", "true");
    panel.hidden = false;
    close.focus({ preventScroll: true });
    handle.hidden = true;
  }
  function closeGuide() {
    video?.pause();
    handle.hidden = false;
    handle.setAttribute("aria-expanded", "false");
    panel.hidden = true;
    handle.focus({ preventScroll: true });
  }
  close.addEventListener("click", closeGuide);
  guide.addEventListener("keydown", event => {
    if (event.key === "Escape" && !panel.hidden && !document.fullscreenElement) {
      event.stopPropagation();
      closeGuide();
    }
  });

  let drag;
  let ignoreClick = false;
  function resetDrag() {
    drag = null;
    handle.style.removeProperty("--tg-pull");
  }
  handle.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    ignoreClick = false;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    const dy = event.clientY - drag.y;
    if (Math.abs(dy) > 8 || Math.abs(event.clientX - drag.x) > 8) ignoreClick = true;
    handle.style.setProperty("--tg-pull", Math.min(22, Math.max(0, dy * .45)) + "px");
  });
  handle.addEventListener("pointerup", event => {
    if (drag?.id !== event.pointerId) return;
    const dy = event.clientY - drag.y;
    const dx = Math.abs(event.clientX - drag.x);
    if (Math.abs(dy) > 8 || dx > 8) ignoreClick = true;
    resetDrag();
    if (dy >= 32 && dy > dx) openGuide();
  });
  handle.addEventListener("lostpointercapture", resetDrag);
  handle.addEventListener("pointercancel", () => { ignoreClick = true; resetDrag(); });
  handle.addEventListener("click", event => {
    if (!ignoreClick || event.detail === 0) openGuide();
  });
  // A two-finger scroll on the tab also opens it on a laptop trackpad.
  let wheelDistance = 0;
  let lastWheel = 0;
  handle.addEventListener("wheel", event => {
    if (event.ctrlKey || event.deltaY <= 0 || Math.abs(event.deltaX) > event.deltaY) {
      wheelDistance = 0;
      return;
    }
    event.preventDefault();
    if (event.timeStamp - lastWheel > 180) wheelDistance = 0;
    lastWheel = event.timeStamp;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1;
    wheelDistance += event.deltaY * unit;
    if (wheelDistance >= 32) {
      wheelDistance = 0;
      openGuide();
    }
  }, { passive: false });
}
