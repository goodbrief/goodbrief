// Check the browser output against the Node-side model after every user action.
export async function verifyWidth(page, width, samples, compute, check, capture) {
  const origin = samples.alerts.deps.network.allowedOrigins[1];
  const errors = [];
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  page.on("pageerror", err => errors.push(err.message));
  const byRole = (role, name) => page.getByRole(role, { name, exact: true });
  const display = v => v == null ? "—" : v.toLocaleString("de-CH", { maximumSignificantDigits: 21 }).replaceAll("'", "’");
  let sample;
  async function open(name) {
    sample = samples[name];
    await page.goto(origin + "/?sample=" + name);
    await byRole("region", sample.viewDefinition.label).waitFor().catch(err => { check(errors, [], "opening " + name); throw err; });
    if (sample.viewDefinition.statistics) {
      check(await byRole("tab", "Dashboard").getAttribute("aria-selected"), "true", "default dashboard");
      await byRole("tab", "Listings").click();
    }
  }
  async function filters() { await byRole("button", "Filters").click(); }
  async function closeFilters() { await page.keyboard.press("Escape"); }
  async function select(label, value) {
    await filters();
    await byRole("combobox", label).click();
    await byRole("option", value).click();
    await closeFilters();
  }
  async function chart(block, region, documentTooltip) {
    const line = block.kind === "timeSeries";
    const values = line ? block.points : block.buckets;
    if (!values.length) {
      check(await region.getByText("No data", { exact: true }).isVisible(), true, block.label);
      return;
    }
    const marks = region.locator(line ? ".recharts-area-dot" : ".recharts-bar-rectangle path");
    await marks.first().waitFor();
    check(await marks.count(), values.length, block.label + " plotted marks");
    // Hover each mark. This checks the actual x label and y value even when
    // Recharts has hidden some axis ticks to fit a narrow viewport.
    for (const [i, value] of values.entries()) {
      await marks.nth(i).hover({ force: true });
      const tooltip = region.locator(".recharts-tooltip-wrapper");
      await tooltip.getByText(String(line ? value.key : value.bucket), { exact: true }).waitFor();
      check((await tooltip.innerText()).includes("· " + display(line ? value.value : value.count)), true, block.label + " y");
      if (documentTooltip && i === 0) await capture(page, width + (line ? "-01b-period" : "-01c-histogram"), false, block.label);
    }
  }
  async function verify(step, expectedTotal, state = {}, viewportOnly = false) {
    const model = compute(sample.viewDefinition, sample.records, state, sample.deps);
    check(model.total, expectedTotal, step + " fixture total");
    check(await page.getByRole("status").innerText(), model.total + (model.total === 1 ? " listing" : " listings"), step + " count");
    const cards = byRole("list", "Listings").getByRole("listitem");
    check(await cards.evaluateAll(items => items.map(item => {
      const title = item.querySelector("h3");
      return {
        title: title.innerText, link: title.querySelector("a")?.getAttribute("href") ?? null,
        image: item.querySelector("img")?.getAttribute("src") ?? null,
        lines: [...item.querySelectorAll("p")].map(p => p.innerText),
        badges: [...item.querySelectorAll("h3 ~ div > div")].map(b => b.innerText),
      };
    })), model.cards.map(c => ({ title: c.title, link: c.link, image: c.image, lines: [c.subtitle, c.price].filter(Boolean), badges: c.badges })), step + " visible cards");
    if (sample.viewDefinition.dedup) check(await (await byRole("button", "Latest observation").getAttribute("aria-pressed")) === "true", model.dedup, "dedup state");
    const nav = byRole("navigation", "Listing pages");
    check(await nav.count(), Number(model.pages > 1), "pagination visibility");
    if (model.pages > 1) {
      check(await nav.locator("span").innerText(), model.page + " / " + model.pages, "current page");
      check(await byRole("button", "Previous").isDisabled(), model.page === 1, "previous");
      check(await byRole("button", "Next").isDisabled(), model.page === model.pages, "next");
    }

    if (model.statistics.length) await byRole("tab", "Dashboard").click();
    for (const block of model.statistics) {
      const region = byRole("region", block.label);
      check((await region.getByRole("heading").textContent()), block.label, step + " statistic");
      if (block.kind === "summary") {
        check(await region.locator("dt,dd").allInnerTexts(), block.values.flatMap(m => [m.label, display(m.value)]), block.label);
      } else if (block.kind === "groupedTable") {
        check(await byRole("table", block.label).getByRole("row").evaluateAll(rows => rows.map(r => [...r.cells].map(c => c.innerText))),
          [["Group", ...block.columns], ...block.rows.map(r => [r.label, ...r.values.map(display)])], block.label);
      } else if (block.kind === "trend") {
        check(await region.locator("p").innerText(), block.value ? { up: "↑ up", down: "↓ down", flat: "→ flat" }[block.value] : "—", block.label);
      } else {
        await chart(block, region, step === "01-alerts");
      }
    }
    if (model.statistics.length) await byRole("tab", "Listings").click();
    await page.mouse.move(0, 0);
    if (viewportOnly) await nav.scrollIntoViewIfNeeded();
    else await page.evaluate(() => window.scrollTo(0, 0));
    await capture(page, width + "-" + step, !viewportOnly, model.total + " listings, page " + model.page + "/" + model.pages);
    check(await cards.evaluateAll(items => items.every(item => [...item.querySelectorAll("h3,p,h3 ~ div > div")].every(child => {
      const rect = child.getBoundingClientRect(), card = item.getBoundingClientRect();
      return rect.left >= card.left && rect.right <= card.right && child.scrollWidth <= child.clientWidth + 1;
    }))), true, step + " content fits its card");
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, step + " fits viewport");
    check(errors, [], step + " browser errors");
  }

  await open("alerts");
  await verify("01-alerts", 7);
  await select("Fuel", "Diesel");
  await verify("02-fuel", 5, { filters: { fuel: "Diesel" } });
  await filters();
  await page.getByLabel("Minimum").fill("70000");
  await closeFilters();
  await verify("03-minimum", 3, { filters: { fuel: "Diesel", price: { min: 70000 } } });
  await filters();
  await page.getByLabel("Maximum").fill("73000");
  await closeFilters();
  const price = { min: 70000, max: 73000 };
  await verify("04-range", 1, { filters: { fuel: "Diesel", price } });
  await open("alerts");
  await filters();
  await page.getByLabel("Title contains").fill("cEdAr");
  await closeFilters();
  await verify("05-text", 2, { filters: { title: "cEdAr" } });
  await open("alerts");
  await byRole("button", "3M").click();
  await verify("06-window", 3, { filters: { dates: "last3Months" } });
  await byRole("button", "All time").click();
  await verify("07-all-dates", 7);
  await byRole("button", "Latest observation").click();
  await verify("08-dedup", 3, { dedup: true });
  await byRole("button", "Latest observation").click();
  await verify("08b-dedup-off", 7);
  await filters();
  await page.getByLabel("Title contains").fill("no matching listing");
  await closeFilters();
  await verify("09-empty", 0, { filters: { title: "no matching listing" } });
  await open("hostile");
  check(await byRole("list", "Listings").locator("a,img,em").count(), 0, "inert titles, links and images");
  await verify("10-hostile", 2);
  await open("housing");
  await verify("10b-qualified", 2);
  check(await page.getByText("On request", { exact: true }).count(), 1, "qualified price");
  await select("Transaction", "rent");
  await filters();
  await page.getByLabel("City").fill("town");
  await byRole("group", "Area").getByLabel("Minimum").fill("80");
  await byRole("group", "Rooms").getByLabel("Maximum").fill("3.5");
  await byRole("group", "Price").getByLabel("Minimum").fill("0");
  await closeFilters();
  await verify("10c-housing-filters", 1, { filters: {
    transaction: "rent", city: "town", area: { min: 80 }, rooms: { max: 3.5 }, price: { min: 0 },
  } });
  await open("classifieds");
  await verify("11-page-one", 53, {}, true);
  await byRole("button", "Next").click();
  await verify("12-page-two", 53, { page: 2 });
  await byRole("button", "Previous").click();
  await verify("13-previous", 53, {}, true);
}
