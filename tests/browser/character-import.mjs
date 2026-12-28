/* global console, window, URL, Buffer */
// Standalone Playwright integration test for the app's Import a PDF route.
// The picker, host and assistant are stubs. PDF.js and the reviewer are real.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { launchBrowser, mount } from "./harness.mjs";

const sheet = JSON.parse(
  readFileSync(
    new URL("../fixtures/phone-character.json", import.meta.url),
    "utf8",
  ),
);
const joinRows = (rows, values) =>
  rows.map((r) => values(r).join(" | ")).join("\n");

const fields = [
  {
    CharacterName: "Ash Rowan",
    ClassLevel: "Druid 2 (Circle of the Moon) / Barbarian…",
    Race: sheet.species,
    Background: sheet.background,
    Alignment: "chaotic good",
    ...sheet.abilities,
    AC: sheet.ac,
    HPMax: sheet.hp.max,
    HPCurrent: "",
    Speed: sheet.speed,
    Perception: "Yes",
    PassivePerception: 15,
    Languages: sheet.languages,
    ArmorProficiencies: sheet.proficiencies.armor.join(", "),
    WeaponProficiencies: sheet.proficiencies.weapons.join(", "),
    ToolProficiencies: sheet.proficiencies.tools.join(", "),
    ...sheet.personality,
    Equipment: sheet.inventory.map((i) => i.name).join(", "),
    Resource: joinRows(sheet.resources, (r) => [
      r.name,
      r.max,
      r.used,
      r.recovery,
    ]),
  },
  {
    SpellcastingAbility: "Wisdom",
    SpellSaveDC: 13,
    SlotsTotal19: 3,
    SlotsExpended19: 0,
    SlotsTotal20: 0,
    SpellList: joinRows(sheet.spellcasting.spells, (s) => [
      s.name,
      s.level,
      s.prepared === null ? "" : s.prepared ? "yes" : "no",
      s.notes,
    ]),
    FeaturesAndTraits: joinRows(sheet.features, (f) => [
      f.name,
      f.source,
      f.notes,
    ]),
    WpnName: "Light Crossbow",
    WpnAtkBonus: "+3",
    WpnDamage: "1d8+2",
    Wpn2Name: "Quarterstaff",
    Wpn2AtkBonus: "+3",
    Wpn2Damage: "1d6+2",
    Wpn3Name: "Healing Word",
    Wpn3Damage: "1d4+3 healing",
    Wpn4Name: "Thunderwave",
    Wpn4AtkBonus: "DC 13 Constitution save",
    Wpn4Damage: "2d8",
    Owner: "Never assign this",
    Shared: "true",
  },
];

// Real field dictionaries with Unicode values, including multiline entries
// and a clipped heading. Keep the PDF and campaign entirely in memory.
function characterPdf() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /AcroForm 3 0 R >>",
    "<< /Type /Pages /Kids [5 0 R 6 0 R] /Count 2 /MediaBox [0 0 612 792] >>",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "",
    "",
  ];
  const refs = [];
  for (const [index, page] of fields.entries()) {
    const n = 5 + index;
    let y = 774;
    const annotations = [];
    for (const [name, value] of Object.entries(page)) {
      const data = Buffer.from("\ufeff" + value, "utf16le")
        .swap16()
        .toString("hex");
      const height = 12 * String(value).split("\n").length + 6;
      const ref = objects.length + 1 + " 0 R";
      annotations.push(ref);
      refs.push(ref);
      objects.push(
        `<< /Type /Annot /Subtype /Widget /FT /Tx /F 4 /Ff 4096 /T (${name}) /V <${data}> /Rect [16 ${y - height} 595 ${y}] /P ${n} 0 R /DA (/Helv 9 Tf 0 g) >>`,
      );
      y -= height + 2;
    }
    assert.ok(y > 0);
    objects[n - 1] =
      `<< /Type /Page /Parent 2 0 R /Resources << /Font << /Helv 4 0 R >> >> /Annots [${annotations.join(" ")}] >>`;
  }
  objects[2] = `<< /Fields [${refs.join(" ")}] /NeedAppearances true /DR << /Font << /Helv 4 0 R >> >> /DA (/Helv 9 Tf 0 g) >>`;
  return encodePdf(objects);
}

function encodePdf(objects) {
  let data = "%PDF-1.7\n";
  const offsets = ["0000000000 65535 f "];
  for (const [i, obj] of objects.entries()) {
    offsets.push(String(data.length).padStart(10, "0") + " 00000 n ");
    data += i + 1 + " 0 obj\n" + obj + "\nendobj\n";
  }
  const start = data.length;
  data += `xref\n0 ${offsets.length}\n${offsets.join("\n")}\ntrailer\n<< /Root 1 0 R /Size ${offsets.length} >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(data).toString("base64");
}

// Also exercise page text and an actual image-only PDF. The image bytes
// come from PDF.js rendering the same printed character in this test.
const printedRows = [
  ["name", "Ash Rowan"],
  ["classes", "Druid", "2", "Circle of the Moon"],
  ["classes", "Barbarian", "1", ""],
  ...Object.entries(sheet.abilities).map(([key, n]) => [key, String(n)]),
  ["max", "20"],
  ["current", ""],
  ["speed", "30 ft."],
  ["skills", "Perception"],
  ["ability", "wis"],
  ["slots", "1", "3", "0"],
  ["slots", "2", "0", "0"],
  ...sheet.spellcasting.spells.map((s) => [
    "spells",
    s.name,
    String(s.level),
    s.prepared == null ? "" : String(s.prepared),
    s.notes,
  ]),
  ...sheet.resources.map((r) => [
    "resources",
    r.name,
    String(r.max),
    String(r.used),
    r.recovery,
  ]),
  ...sheet.inventory.map((i) => [
    "inventory",
    i.name.replace("’", "'"),
    String(i.qty),
  ]),
  ...sheet.features.map((f) => ["features", f.name, f.source, f.notes]),
  ["actions", "Healing Word", "direct", "", "", "healing", "1d4+3", ""],
  ["actions", "Thunderwave", "save", "con", "13", "damage", "2d8", ""],
];
function printedPdf(image, rows = printedRows) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 612 792] >>",
    "",
    "",
  ];
  let content;
  if (image) {
    const data = Buffer.from(image.jpeg, "base64").toString("hex") + ">";
    objects[2] =
      "<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Scan 4 0 R >> >> /Contents 5 0 R >>";
    objects[3] = `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/ASCIIHexDecode /DCTDecode] /Length ${data.length} >>\nstream\n${data}\nendstream`;
    content = "q 612 0 0 792 0 0 cm /Scan Do Q";
  } else {
    objects[2] =
      "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F 4 0 R >> >> /Contents 5 0 R >>";
    objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
    const lines = rows.map(([key, ...v]) => {
      const text =
        key === "classes"
          ? v[0] + " " + v[1] + (v[2] ? " (" + v[2] + ")" : "")
          : v.join(" | ");
      return key + ": " + text;
    });
    content = lines
      .map(
        (line, index) =>
          "BT /F 10 Tf 18 " +
          (767 - index * 15) +
          " Td <" +
          Buffer.from(line).toString("hex") +
          "> Tj ET",
      )
      .join("\n");
  }
  objects.push(
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  );
  return encodePdf(objects);
}

const modules = {
  [fileURLToPath(import.meta.url)]: `
    import {createElement} from "react";
    import {createRoot} from "react-dom/client";
    import {ImportPdfPanel} from "@/features/import/ImportPdfPanel";
    import "@/index.css";
    createRoot(document.getElementById("board")).render(createElement(ImportPdfPanel,{onClose(){}}));
  `,
  "@/lib/platform": "export const inTauri=true;",
  "@tauri-apps/plugin-dialog":
    'export const open=async()=>"/fictional/Ash.pdf";',
  "@tauri-apps/plugin-store":
    "export const load=async()=>({get:async()=>null});",
  "@/features/agent/agent": `
    export const describeError=String;
    export function createClient(){
      return {beta:{messages:{stream(request,{signal}){
        const payload=request.messages[0].content;
        if(payload.length!==1 || payload[0].type!=="image" || !payload[0].source.data.startsWith("/9j/"))
          throw Error("Expected a single JPEG");
        window.scans++;
        return {async finalMessage(){
          if(window.waitForCancel) await new Promise(resolve=>signal.addEventListener("abort",()=>{
            window.scanAborted=true;
            resolve();
          },{once:true}));
          const rows=window.printedRows.map(([key,...values])=>({key,values,original:values.join(" ")}));
          return {stop_reason:"end_turn",content:[{type:"text",text:JSON.stringify({rows,unmatched:[]})}]};
        }};
      }}}};
    }
  `,
  "@/stores/import-store": `export const useImportStore=select=>select({stage:"idle"});`,
  "@/stores/campaign-store": `
    const state={
      campaign:{id:"test",path:"/fictional",rules:"dnd5e"},
      elements:[{id:"ash1",type:"character",name:"Ash Rowan",path:"characters/ash1.md"},{id:"ash2",type:"character",name:"Ash Rowan",path:"characters/ash2.md"}],
      refreshElements:async()=>{},reloadElement:async()=>{},
    };
    export const flushCampaignSaves=async()=>true,useCampaignStore=select=>select(state);
    useCampaignStore.getState=()=>state;
  `,
  "@/lib/tauri": `
    export const errorMessage=e=>e.message||String(e);
    export const table={};
    export const secrets={getApiKey:async()=>{window.secretRead=true;return "fixture"}};
    export const storage={
      characterPdfBytes:async()=>{
        if(window.pausePdf) await new Promise(resolve=>{window.releasePdf=resolve;});
        return Uint8Array.from(atob(window.source),ch=>ch.charCodeAt(0)).buffer;
      },
      readElement:async id=>({id,type:"character",name:"Ash Rowan",version:"v0",role:"npc",sheet:{...window.saved,owner:"Mira",speed:"25 ft."},...window.sharing}),
      commitCharacter:async input=>{
        window.commits.push(structuredClone(input));
        return {id:input.id,name:input.name||"Ash Rowan"};
      },
      importDocument:async()=>{window.attachments++;return {path:"docs/ash.pdf",bytes:123,name:"Ash.pdf"}},
      createElement:async(kind,name,meta)=>{
        if(!window.retryDocument){window.retryDocument=true;throw Error("Test attachment failure");}
        window.documentRecord={kind,name,meta};
      },
    };
  `,
};

const source = characterPdf();
const browser = await launchBrowser();
const page = await browser.newPage();
page.setDefaultTimeout(12000);
const errors = [];
page.on("pageerror", (err) => errors.push(err.message));
page.on("request", (request) => {
  if (
    /^https?:/.test(request.url()) &&
    new URL(request.url()).origin !== "http://127.0.0.1"
  )
    errors.push("Unexpected external request");
});
const button = (name) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
const confirm = page.getByLabel(/I checked the selected values/);
const heading = (title) => page.getByRole("heading", { name: title });

async function review() {
  await page.goto("http://127.0.0.1/");
  await heading("Import a PDF").waitFor();
  assert.ok(await button(/^Book /).isVisible());
  await button(/^5e character sheet/).click();
  await button("Choose character PDF").click();
  await button("Review locally").waitFor();
  await page.getByAltText("Preview page 1").click();
  await page.getByRole("dialog").waitFor();
  await button("Close preview").click();
  const selected = page.getByRole("checkbox", { name: /Page [12] ·/ });
  assert.equal(await selected.count(), 2);
  for (const field of await selected.all()) await field.uncheck();
  assert.ok(await button("Review locally").isDisabled());
  for (const field of await selected.all()) await field.check();
  await button("Review locally").click();
  await heading("Review 5e character").waitFor();
}

async function create() {
  await review();
  const save = button("Create private PC");
  await confirm.check();
  assert.ok(await save.isDisabled(), "A clipped class must be resolved");
  await page.getByLabel("Class", { exact: true }).nth(1).fill("Barbarian");
  await page.getByLabel("Level", { exact: true }).nth(1).fill("1");
  assert.equal(await confirm.isChecked(), false);
  await heading(/Druid 2 \(Circle of the Moon\) \/ Barbarian 1/).waitFor();
  await page.getByText("Passive Perception 15 · Spell save DC 13").waitFor();
  await page
    .getByLabel(/Separate Shillelagh attack/)
    .selectOption({ label: "Quarterstaff" });
  await page.getByLabel(/Keep the complete original PDF/).check();
  await confirm.check();
  assert.ok(
    await save.isEnabled(),
    (await page.getByRole("alert").allTextContents()).join("\n"),
  );
  await page.evaluate(() => {
    window.source = "AA==";
  });
  await save.click();
  await page.getByText(/The source PDF changed/).waitFor();
  assert.equal(await page.evaluate(() => window.commits.length), 0);
  await page.evaluate((bytes) => {
    window.source = bytes;
  }, source);
  await save.click();
  await button("Retry document only").waitFor();
  await button("Retry document only").click();
  await page.waitForFunction(() => window.documentRecord);
  const { commits, attachments, documentRecord } = await page.evaluate(() => ({
    commits: window.commits,
    attachments: window.attachments,
    documentRecord: window.documentRecord,
  }));
  assert.equal(commits.length, 1);
  assert.equal(attachments, 1);
  assert.equal(documentRecord.meta.shared, false);
  const [request] = commits;
  assert.equal(request.name, "Ash Rowan");
  assert.equal(request.role, "pc");
  assert.equal(request.campaignPath, "/fictional");
  assert.equal(request.patch.version, 1);
  assert.doesNotMatch(
    JSON.stringify(request),
    /Never assign this|Wpn3Damage|Ash\.pdf/,
  );
  const data = {};
  for (const { path, value } of request.patch.changes) {
    const parent = path.slice(0, -1).reduce((v, k) => (v[k] ??= {}), data);
    parent[path.at(-1)] = value;
  }
  assert.deepEqual(data.classes, sheet.classes);
  assert.equal(data.level, 3);
  assert.ok(!data.owner && !data.shared);
  assert.deepEqual(data.abilities, sheet.abilities);
  assert.deepEqual(data.spellcasting.slots, sheet.spellcasting.slots);
  assert.equal(data.spellcasting.slotsAuto, false);
  assert.equal(data.hp.current, null);
  assert.equal(data.hp.max, sheet.hp.max);
  assert.deepEqual(data.proficiencies, sheet.proficiencies);
  assert.deepEqual(data.personality, sheet.personality);
  const rowContents = ({ id, ...r }) => {
    assert.match(id, /^[0-9a-f]{8}$/);
    return r;
  };
  for (const group of ["features", "inventory", "resources"]) {
    assert.deepEqual(
      data[group].map(rowContents),
      sheet[group].map(rowContents),
    );
  }
  assert.deepEqual(
    data.spellcasting.spells.map(rowContents),
    sheet.spellcasting.spells.map(rowContents),
  );
  assert.equal(data.attacks[0].bonusMode, "total");
  assert.equal(data.attacks[0].bonus, "+3");
  assert.equal(data.attacks[1].damage, "1d6+2");
  const variant = data.attacks.find((a) => a.name === "Shillelagh");
  assert.equal(variant.damage, "1d8+3");
  assert.equal(variant.itemId, data.inventory[1].id);
  assert.equal(variant.spellId, data.spellcasting.spells[0].id);
  assert.equal(data.actions[0].effect, "healing");
  assert.equal(data.actions[0].formula, "1d4+3");
  assert.equal(data.actions[1].resolution, "save");
  assert.equal(data.actions[1].dc, 13);
  assert.equal(data.actions[1].saveAbility, "con");
}

async function repair() {
  await review();
  const destination = page.getByLabel("Destination");
  for (const [sharing, label] of [
    [{ shared: true, audience: [] }, "Shared with all players"],
    [{ shared: false, audience: [] }, "Private"],
    [{ shared: true }, "Shared with all players"],
    [
      { shared: true, audience: null },
      "Invalid audience · Private until repaired",
    ],
    [{ shared: true, audience: ["Mira"] }, "Shared with Mira"],
  ]) {
    await page.evaluate((value) => {
      window.sharing = value;
    }, sharing);
    await destination.selectOption("ash1");
    await page.getByText("Owner · Mira · " + label, { exact: true }).waitFor();
    await destination.selectOption("");
    await page.getByText(/Owner · Mira/).waitFor({ state: "hidden" });
  }
  await page.getByLabel("Destination").selectOption("ash2");
  await page.getByText(/Owner · Mira/).waitFor();
  await page.getByLabel(/Use Speed 30 ft/).check();
  await page.getByLabel(/Change NPC to PC/).check();
  await confirm.check();
  await button("Apply selected changes").click();
  await heading("Ash Rowan saved").waitFor();
  const commits = await page.evaluate(() => window.commits);
  assert.equal(commits.length, 1);
  assert.deepEqual(commits[0], {
    id: "ash2",
    baseVersion: "v0",
    campaignId: "test",
    campaignPath: "/fictional",
    role: "pc",
    patch: { version: 1, changes: [{ path: ["speed"], value: "30 ft." }] },
  });
}

async function repairAttacksAndSlots() {
  await review();
  await page.evaluate(() => {
    window.saved.attacks = [
      {
        id: "bbbb0001",
        name: "Healing Word",
        bonus: "+5",
        damage: "1d4+3",
        notes: "Bonus action",
      },
      { id: "bbbb0002", name: "Thunderwave", bonus: "+5", damage: "2d8" },
      { id: "bbbb0003", name: "Quarterstaff", bonus: "+3", damage: "1d6+2" },
    ];
    window.saved.actions = [];
    window.saved.spellcasting.slots[1].used = 3;
    window.saved.inventory.find((item) => item.name === "Staff").qty = 4;
  });
  await page.getByLabel("Destination").selectOption("ash2");
  await page.getByText(/Owner · Mira/).waitFor();
  const save = button("Apply selected changes");
  await page.getByLabel("Use Item Staff", { exact: true }).check();
  const quantity = page.getByLabel("Quantity", { exact: true });
  assert.equal(await quantity.inputValue(), "4");
  await quantity.fill("1");
  assert.equal(await quantity.inputValue(), "1");
  const heal = page.getByLabel("Saved attack for Healing Word");
  await page.getByLabel("Use Action Healing Word").check();
  await confirm.check();
  assert.ok(await save.isDisabled());
  assert.equal(await heal.inputValue(), "");
  await heal.selectOption("0");
  await page.getByLabel("Use Action Thunderwave").check();
  await page.getByLabel("Saved attack for Thunderwave").selectOption("1");
  await page.getByLabel("Use Spell level 1").check();
  await confirm.check();
  assert.ok(await save.isDisabled());
  const approve = page.getByLabel(
    /Apply change · Level 1 · saved max 3 · used 3 · proposed max 3 · used 0/,
  );
  await approve.check();
  assert.ok(!(await confirm.isChecked()));
  await confirm.check();
  assert.ok(await save.isEnabled());
  await button("Refresh comparison and clear selections").click();
  await page.getByLabel("Use Action Healing Word").check();
  assert.equal(await heal.inputValue(), "");
  await heal.selectOption("0");
  await page.getByLabel("Use Action Thunderwave").check();
  await page.getByLabel("Saved attack for Thunderwave").selectOption("1");
  await page.getByLabel("Use Spell level 1").check();
  assert.ok(!(await approve.isChecked()));
  await approve.check();
  await confirm.check();
  await save.click();
  await heading("Ash Rowan saved").waitFor();
  const commits = await page.evaluate(() => window.commits);
  assert.equal(commits.length, 1);
  const changes = Object.fromEntries(
    commits[0].patch.changes.map(({ path, value }) => [path.join("."), value]),
  );
  assert.deepEqual(changes.attacks, [{ id: "bbbb0003" }]);
  assert.equal(changes.actions[0].effect, "healing");
  assert.equal(changes.actions[0].formula, "1d4+3");
  assert.equal(changes.actions[0].notes, "Bonus action");
  assert.equal(changes.actions[1].saveAbility, "con");
  assert.equal(changes.actions[1].dc, 13);
  assert.equal(changes["spellcasting.slots.1.used"], 0);
}

async function offlineControl() {
  // Same name and total level as the reported PC. A single class should
  // retain its own slot pools and must not acquire a Barbarian level.
  const single = printedPdf(null, [
    ...printedRows.filter(([k]) => !["classes", "slots"].includes(k)),
    ["classes", "Druid", "3", "Circle of the Moon"],
    ["slots", "1", "4", "0"],
    ["slots", "2", "2", "0"],
  ]);
  await page.goto("http://127.0.0.1/");
  await page.evaluate((bytes) => {
    window.source = bytes;
    window.pausePdf = true;
  }, single);
  await button(/^5e character sheet/).click();
  await button("Choose character PDF").click();
  await page.waitForFunction(() => window.releasePdf !== undefined);
  await button("Cancel").click();
  await page.evaluate(() => {
    window.pausePdf = false;
    window.releasePdf();
  });
  await page.context().setOffline(true);
  try {
    assert.equal(await button("Review locally").count(), 0);
    await button("Choose character PDF").click();
    await button("Review locally").click();
    await heading(/Level 3 Druid \(Circle of the Moon\)/).waitFor();
    assert.equal(await page.getByLabel("Class", { exact: true }).count(), 1);
    for (const [level, max] of [
      ["1", "4"],
      ["2", "2"],
    ]) {
      const row = page
        .locator("section")
        .filter({ has: page.getByLabel("Use Spell level " + level) });
      assert.equal(
        await row.getByLabel("Maximum", { exact: true }).inputValue(),
        max,
      );
    }
    assert.deepEqual(await page.getByRole("alert").allTextContents(), []);
    assert.ok(!(await page.evaluate(() => window.secretRead)));
    assert.equal(await page.evaluate(() => window.commits.length), 0);
  } finally {
    await page.context().setOffline(false);
  }
}

async function printedAndScanned() {
  const read = async (bytes) => {
    await page.goto("http://127.0.0.1/");
    await page.evaluate((bytes) => {
      window.source = bytes;
    }, bytes);
    await button(/^5e character sheet/).click();
    await button("Choose character PDF").click();
    await button("Review locally").waitFor();
  };
  async function checkRows() {
    await heading(/Druid 2 \(Circle of the Moon\) \/ Barbarian 1/).waitFor();
    assert.equal(await page.getByLabel("Spell", { exact: true }).count(), 8);
    assert.equal(await page.getByLabel("Feature", { exact: true }).count(), 11);
    assert.equal(await page.getByLabel("Item", { exact: true }).count(), 6);
    assert.equal(await page.getByLabel("Resource", { exact: true }).count(), 3);
    assert.equal(await page.getByLabel("Action", { exact: true }).count(), 2);
    assert.deepEqual(await page.getByRole("alert").allTextContents(), []);
    assert.deepEqual(await page.evaluate(() => window.commits), []);
  }

  await read(printedPdf());
  const image = await page
    .getByAltText("Preview page 1")
    .evaluate(async (img) => {
      await img.decode();
      return {
        width: img.naturalWidth,
        height: img.naturalHeight,
        jpeg: img.src.split(",")[1],
      };
    });
  await button("Review locally").click();
  await checkRows();
  assert.ok(!(await page.evaluate(() => window.secretRead)));
  await button("Discard draft").click();

  await read(printedPdf(image));
  await page.getByText(/Image or empty page/).waitFor();
  await button("Review locally").click();
  await heading("Review 5e character").waitFor();
  assert.ok(await button("Create private PC").isDisabled());
  assert.ok(!(await page.evaluate(() => window.secretRead)));
  await button("Discard draft").click();
  await page.getByLabel("Include image in optional scan help").check();
  const send = button("Send 1 selected image and review");
  assert.equal(await page.evaluate(() => window.scans), 0);
  // Exercise interrupted scans and verify that a late reply is ignored.
  await page.evaluate(() => {
    window.waitForCancel = true;
  });
  await send.click();
  await button("Cancel").click();
  await page.waitForFunction(() => window.scanAborted);
  await send.waitFor();
  assert.ok(!(await heading("Review 5e character").isVisible()));
  await page.evaluate(() => {
    window.waitForCancel = false;
  });
  await send.click();
  await checkRows();
  assert.equal(await page.evaluate(() => window.scans), 2);
  assert.ok(
    await page
      .getByText(/Scan suggestion/)
      .first()
      .isVisible(),
  );
}

try {
  await page.addInitScript(
    ({ source, sheet, printedRows }) => {
      window.source = source;
      window.saved = sheet;
      window.sharing = { shared: true, audience: ["Mira"] };
      window.commits = [];
      window.attachments = 0;
      window.scans = 0;
      window.printedRows = printedRows;
    },
    { source, sheet, printedRows },
  );
  await mount(page, "tests/browser/character-import.mjs", modules);
  await create();
  assert.ok(!(await page.evaluate(() => window.secretRead)));
  await repair();
  await repairAttacksAndSlots();
  assert.ok(!(await page.evaluate(() => window.secretRead)));
  await printedAndScanned();
  await offlineControl();
  assert.deepEqual(errors, []);
  console.log(
    "Character PDF forms, printed text, image previews, cancellation, private creation and repair passed.",
  );
} catch (e) {
  console.error(errors, await page.getByRole("alert").allTextContents());
  throw e;
} finally {
  await browser.close();
}
