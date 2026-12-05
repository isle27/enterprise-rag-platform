import { expect, test } from "@playwright/test";
import { defaultRetrieval } from "../src/api";

const routes = [
  ["/", "Overview"], ["/bases", "Knowledge Bases"], ["/documents", "Documents"],
  ["/chat", "AI Workspace"], ["/retrieval", "Retrieval Playground"], ["/prompts", "Prompt Studio"],
  ["/evaluations", "Evaluations"], ["/observability", "Observability"], ["/settings", "Settings"],
] as const;

test("sign-in visual settles and honors reduced motion", async ({page}) => {
  await page.route("**/api/me", route=>route.fulfill({status:401,json:{detail:"Sign in to continue"}}));
  await page.route("**/api/health", route=>route.fulfill({json:{database:true}}));
  await page.goto("/settings");
  await expect(page.getByRole("heading",{name:"Sign in to Citeframe"})).toBeVisible();
  const signal = page.locator(".index-paths b");
  await expect(page.locator(".login-form")).toHaveCSS("animation-name","sign-in-arrive");
  const current = page.locator(".current-indigo");
  await expect(current).toHaveCSS("animation-iteration-count","infinite");
  const initial = await current.evaluate(node=>getComputedStyle(node).transform);
  await expect.poll(()=>current.evaluate(node=>getComputedStyle(node).transform)).not.toBe(initial);
  await expect(signal).toHaveCSS("animation-iteration-count","2");
  await page.getByRole("button", {name:"Pause background motion"}).click();
  await expect(current).toHaveCSS("animation-play-state","paused");
  await expect(page.getByRole("button", {name:"Play background motion"})).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", {name:"Play background motion"})).toBeVisible();
  await page.emulateMedia({reducedMotion:"reduce"});
  await expect(signal).toHaveCSS("animation-name","none");
  await expect(current).toHaveCSS("animation-name","none");
  await expect(page.locator(".login-form")).toHaveCSS("animation-name","none");
  await expect(page.getByRole("button", {name:/background motion/})).toHaveCount(0);
  await expect(page.getByLabel("Email address")).toBeEditable();
});

test("the inset navigation keeps its geometry while the session loads", async ({page}) => {
  await page.setViewportSize({width:1440,height:900});
  let resolveSession!: () => void;
  const ready = new Promise<void>(resolve => { resolveSession=resolve; });
  await page.route("**/api/**",async route => {
    const path = new URL(route.request().url()).pathname;
    if(path === "/api/me") { await ready; return route.fulfill({json:{email:"test@example.com"}}); }
    if(path === "/api/health") return route.fulfill({json:{database:true,generation:true}});
    if(path === "/api/preferences") return route.fulfill({json:{theme:"light"}});
    if(path === "/api/overview") return route.fulfill({json:{totals:{},ingestion:[],activity:[],evaluation:[]}});
    return route.fulfill({json:[]});
  });
  try {
    await page.goto("/");
    const header = page.locator(".masthead");
    await expect(header).toHaveAttribute("aria-busy","true");
    const nav = page.getByRole("navigation",{name:"Main navigation"});
    const before = await nav.boundingBox();
    const inset = await header.boundingBox();
    expect(inset!.x).toBeGreaterThan(0);
    expect(inset!.y).toBeGreaterThan(0);
    expect(inset!.x+inset!.width).toBeLessThan(1440);
    resolveSession();
    await expect(page.getByRole("heading",{name:"Overview",exact:true})).toBeVisible();
    await expect(header).toHaveAttribute("aria-busy","false");
    expect(await nav.boundingBox()).toEqual(before);
  } finally { resolveSession(); }
});

for (const theme of ["light", "dark"]) {
  for (const width of [390, 768, 1024, 1440]) {
    test(`all workspace pages in ${theme} at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const health = { database: true, generation: true, models: ["qwen3:4b"], embedding_available: true, embedding_model: "nomic-embed-text:latest" };
      const preferences = { theme, model: null, prompt_version: 1, temperature: .1, max_tokens: 512 };
      const base = { id: "base", name: "Operations handbook", description: "Internal reference documents", documents: 1 };
      const trace = { id: "trace", kind: "chat", model: "qwen3:4b", duration_ms: 1727, created_at: "2026-11-25T11:00:00Z" };
      let signedIn = false;

      await page.route("**/api/**", route => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/me" && !signedIn) return route.fulfill({ status:401, json:{detail:"Sign in to continue"} });
        if (path === "/api/auth/login") {
          signedIn = true;
          return route.fulfill({ json:{id:"test",email:"browser-test@example.com"} });
        }
        const responses: Record<string,unknown> = {
          "/api/me": {email:"browser-test@example.com"}, "/api/preferences": preferences, "/api/health": health,
          "/api/bases": [base], "/api/conversations": [{id:"chat",title:"How long are delivery records retained?",kb_id:base.id}],
          "/api/documents": [{id:"doc",kb_id:base.id,base:base.name,name:"dispatch-procedures-and-recovery-notes.md",status:"indexed",progress:100}],
          "/api/prompts": [{version:1,title:"Grounded answers",instructions:"Answer directly using evidence and cite supporting passages."}],
          "/api/traces": [trace],
          "/api/bases/base": {...base,retrieval:defaultRetrieval},
          "/api/documents/doc": {id:"doc",name:"Dispatch procedures",status:"indexed",chunks:[{id:"chunk",body:"The fallback queue holds 240 messages.",position:0}]},
          "/api/traces/trace": {...trace,usage:{},config:defaultRetrieval,stages:[{stage:"Vector retrieval",start_ms:45,duration_ms:135}]},
          "/api/runs/run": {id:"run",model:"qwen3:4b",status:"completed",created_at:trace.created_at,config:defaultRetrieval,
            results:[{question:"What is the queue capacity?",expected:"240 messages",answer:"240 messages",metrics:{recall_at_k:1}}]},
          "/api/overview": {totals:{knowledge_bases:1,documents:1,indexed:1,chunks:8,conversations:1,queries:2,latency_ms:1727},
            ingestion:[{status:"indexed",count:1}],activity:[trace],evaluation:[]},
        };
        return route.fulfill({json:responses[path]??[]});
      });
      await page.addInitScript((value) => localStorage.setItem("indexroom-theme", value), theme);
      await page.goto("/");
      await expect(page.getByRole("heading",{name:"Sign in to Citeframe"})).toBeVisible();
      if (width === 1440 || width === 390) await page.screenshot({path:test.info().outputPath("sign-in.png")});
      await page.getByLabel("Email address").fill("browser-test@example.com");
      await page.getByLabel("Password").fill("browser-test-password");
      await page.getByRole("button",{name:"Sign in",exact:true}).click();
      await expect(page.getByRole("heading",{name:"Overview",exact:true})).toBeVisible();
      const reducedMotion = theme === "dark" && width === 390;
      if (reducedMotion) await page.emulateMedia({reducedMotion:"reduce"});
      const nav = page.getByRole("navigation",{name:"Main navigation"});
      const navHeight = width >= 1440 ? await nav.evaluate(node => node.clientHeight) : null;

      for (const [path, title] of routes) {
        if (path !== "/") {
          if (width <= 760) await page.getByRole("button",{name:"Open navigation"}).click();
          await page.getByRole("navigation").getByRole("link",{name:title,exact:true}).click();
        }
        await expect(page.getByRole("heading",{name:title,exact:true,level:1})).toBeVisible();
        await expect(page.locator("html")).toHaveAttribute("data-theme",theme);
        await expect(page.locator(".ambient-current")).toHaveCount(2);
        if (title === "Overview") {
          const totals = page.locator(".home-totals");
          await expect(totals.locator(".home-columns")).toHaveCount(0);
          if (width >= 1024) {
            const panels = page.locator(".home-columns > .panel");
            await expect(panels).toHaveCount(4);
            const bounds = await panels.evaluateAll(nodes => nodes.map(node => {
              const {top,bottom} = node.getBoundingClientRect();
              return [top,bottom];
            }));
            expect(bounds[0]).toEqual(bounds[1]);
            expect(bounds[2]).toEqual(bounds[3]);
          }
        }
        if (width >= 1024 && (title === "Observability" || title === "Evaluations")) {
          const group = title === "Observability" ? '[data-room="observability"] .split' : ".eval-setup";
          const panels = page.locator(group+" > *");
          await expect(panels).toHaveCount(2);
          const bounds = await panels.evaluateAll(nodes => nodes.map(node => {
            const {top,bottom} = node.getBoundingClientRect();
            return [top,bottom];
          }));
          expect(bounds[0]).toEqual(bounds[1]);
        }
        if (navHeight !== null) expect(await nav.evaluate(node => node.clientHeight)).toBe(navHeight);
        if (reducedMotion) {
          expect(await page.locator(".route-content").evaluate(node => node.getAnimations().length)).toBe(0);
        }
        if (title === "AI Workspace" && width === 390) {
          const history = page.getByRole("button", {name:"History",exact:true});
          await expect(history).toHaveAttribute("aria-expanded","false");
          await history.click();
          await expect(page.getByRole("button", {name:"How long are delivery records retained?"})).toBeVisible();
          await history.click();
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth), title).toBeLessThanOrEqual(width);
        if (width === 1440 || width === 390) {
          await page.screenshot({path:test.info().outputPath(title.toLowerCase().replaceAll(" ","-")+".png"),fullPage:true});
        }
      }

      if (width <= 760) {
        const trigger = page.getByRole("button",{name:"Open navigation"});
        await trigger.click();
        await expect(page.getByRole("link",{name:"Citeframe overview"})).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(trigger).toBeFocused();
      }
      if (width === 1440) {
        for (const [path, name, label] of [
          ["/bases/base","Retrieval configuration","knowledge-base-detail"],
          ["/documents?preview=doc","Dispatch procedures","document-preview"],
          ["/observability/trace","Execution stages","trace-detail"],
          ["/evaluations?run=run","Case results","evaluation-result"],
        ] as const) {
          await page.goto(path);
          await expect(page.getByRole("heading",{name,exact:true})).toBeVisible();
          await expect(page.locator("html")).toHaveAttribute("data-theme",theme);
          await page.screenshot({path:test.info().outputPath(label+".png"),fullPage:true,animations:"disabled"});
        }
      }
    });
  }
}
