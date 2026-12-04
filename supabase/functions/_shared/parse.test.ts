// Enhetstester for parse.ts og reconcile.ts. Kjør:  deno test --allow-read supabase/functions/_shared/
// (virker også under Node 22: node --experimental-strip-types --test parse.test.ts)
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import {
  classifyRole, mapTradeType, normalizeLines, parseAmount, parseBodyFallback, parseDateAny, parseKrt1500, parseMessage, PARSER_VERSION,
  sameTransaction,
} from "./parse.ts";
import type { ParsedTrade } from "./parse.ts";
import { planReconciliation } from "./reconcile.ts";

// deno-lint-ignore no-explicit-any
const test: (name: string, fn: () => void | Promise<void>) => void = (globalThis as any).Deno?.test
  ? (n, f) => (globalThis as any).Deno.test(n, f)
  : (await import("node:test")).test as never;

const FX = new URL("./fixtures/", import.meta.url);
const read = (f: string) => readFileSync(new URL(f, FX), "utf8");

// ---------------------------------------------------------------------------------------------
// Hjelpefunksjoner
// ---------------------------------------------------------------------------------------------
test("parseAmount: norsk tallformat", () => {
  assert.equal(parseAmount("6 150", "qty", "no"), 6150);
  assert.equal(parseAmount("6 150", "qty", "no"), 6150); // NBSP som tusenskille
  assert.equal(parseAmount("38,644", "price", "no"), 38.644);
  assert.equal(parseAmount("20 361,4", "sum", "no"), 20361.4);
  assert.equal(parseAmount("1 234 567,89", "sum", "no"), 1234567.89);
  assert.equal(parseAmount("0", "price", "no"), 0);
  assert.equal(parseAmount("Du har ikke lagt inn informasjon her", "price", "no"), null);
  assert.equal(parseAmount("", "qty", "no"), null);
  assert.equal(parseAmount(null, "qty", "no"), null);
});
test("parseAmount: fritekst (auto)", () => {
  assert.equal(parseAmount("16,400", "qty"), 16400);
  assert.equal(parseAmount("10.253.432", "qty"), 10253432);
  assert.equal(parseAmount("20.000", "qty"), 20000);
  assert.equal(parseAmount("6.20", "price"), 6.2);
  assert.equal(parseAmount("0,632", "price"), 0.632);
  assert.equal(parseAmount("1,234.56", "sum"), 1234.56);
  assert.equal(parseAmount("1.234,56", "sum"), 1234.56);
});
test("parseDateAny", () => {
  assert.equal(parseDateAny("04.12.2026"), "2026-12-04");
  assert.equal(parseDateAny("2026-11-27; 09:03: UTC time"), "2026-11-27");
  assert.equal(parseDateAny("4 December 2026"), "2026-12-04");
  assert.equal(parseDateAny("den 23. oktober 2026"), "2026-10-23");
  assert.equal(parseDateAny("11/25/2026", "mdy"), "2026-11-25");
  assert.equal(parseDateAny("10/09/2026", "mdy"), "2026-10-09");
  assert.equal(parseDateAny("10/09/2026", "dmy"), "2026-09-10");
  assert.equal(parseDateAny("31.02.2026"), null);
  assert.equal(parseDateAny("ingen dato"), null);
});
test("classifyRole", () => {
  const c = classifyRole;
  for (const r of ["CEO", "Konsernsjef", "Adm. direktør", "Administrerende direktør", "Interim CEO", "President & CEO", "Daglig leder"]) assert.equal(c(r), "ceo", r);
  for (const r of ["CFO", "Finansdirektør", "Chief Financial Officer", "EVP and CFO", "Group CFO"]) assert.equal(c(r), "cfo", r);
  for (const r of ["Styreleder", "Styremedlem", "Board member", "Vice Chairman", "Chair", "Director", "Employee representative board member", "Varamedlem styret."]) assert.equal(c(r), "board", r);
  for (const r of ["Konserndirektør", "EVP HR", "COO Feed", "Head of Finance", "Direktør Bedriftsmarked", "Chief People Officer"]) assert.equal(c(r), "other_exec", r);
  for (const r of ["Advisor", "Observatør til styret i Techstep ASA"]) assert.equal(c(r), "other", r);
  for (const r of [null, undefined, "", "N/A"]) assert.equal(c(r), "unknown", String(r));
  assert.equal(c("Deputy CEO"), "other_exec");
});
test("mapTradeType", () => {
  assert.equal(mapTradeType("Kjøp"), "buy");
  assert.equal(mapTradeType("Purchase"), "buy");
  assert.equal(mapTradeType("Salg"), "sell");
  assert.equal(mapTradeType("Tegning"), "subscription");
  assert.equal(mapTradeType("Utlån"), "other");
  assert.equal(mapTradeType("Avhendelse av aksjeopsjon"), "other");
  assert.equal(mapTradeType("Annen transaksjonstype", "Tingsinnskudd"), "other");
  assert.equal(mapTradeType("Annen transaksjonstype", "Tildeling av aksjer"), "allocation");
  assert.equal(mapTradeType("Annen transaksjonstype", "Gave til barn"), "gift");
  assert.equal(mapTradeType("Annen transaksjonstype", "Pantsettelse av aksjer"), "pledge");
  assert.equal(mapTradeType("Annen transaksjonstype", "Utøvelse av opsjon"), "exercise");
  assert.equal(mapTradeType(null), "unknown");
});
test("sameTransaction", () => {
  const a = { trade_type: "buy", quantity: 100, trade_date: "2026-11-01", price: 10, isin: null, insider_name: "Ola Nordmann", related_entity: null } as const;
  assert.equal(sameTransaction(a, { ...a, insider_name: "NORDMANN OLA" }), true);
  assert.equal(sameTransaction(a, { ...a, insider_name: "Kari Hansen" }), false);
  assert.equal(sameTransaction(a, { ...a, quantity: 101 }), false);
  assert.equal(sameTransaction(a, { ...a, trade_date: null }), false);
});

// ---------------------------------------------------------------------------------------------
// Fixtures: forventet resultat per kantfall (verifisert manuelt mot kilde-PDF)
// ---------------------------------------------------------------------------------------------
interface Case {
  name: string; kind: "krt" | "msg"; description: string;
  message?: { title: string; publishedAt: string; issuerName: string; isCorrection: boolean; bodyFile: string; attachmentFiles: string[] };
  expectStatus?: string; expectUsed?: string;
  expect: Record<string, unknown>[];
}
const cases: Case[] = readdirSync(FX).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(read(f)));
const PICK = ["trade_type", "is_open_market", "quantity", "price", "total_amount", "currency", "trade_date", "insider_name", "role_class", "related_entity",
  "is_closely_associated", "option_program", "holdings_after", "confidence", "source"];
const pick = (t: ParsedTrade) => Object.fromEntries(PICK.map((k) => [k, (t as unknown as Record<string, unknown>)[k]]));

function runMessage(c: Case, att = (f: string) => read(f)) {
  const m = c.message!;
  return parseMessage({
    title: m.title, body: read(m.bodyFile), publishedAt: m.publishedAt, issuerName: m.issuerName, isCorrection: m.isCorrection,
    attachments: m.attachmentFiles.map((f) => ({ text: att(f) })),
  });
}

assert.ok(cases.length >= 15, "forventer minst 15 fixtures");

for (const c of cases) {
  if (c.kind === "krt") {
    for (const variant of ["unpdf", "layout"] as const) {
      test(`fixture ${c.name} [${variant}]: ${c.description}`, () => {
        const got = parseKrt1500(read(`${c.name}.${variant}.txt`));
        assert.deepEqual(got.map(pick), c.expect);
        for (const t of got) {
          assert.equal(t.parser_version, PARSER_VERSION);
          assert.ok(t.evidence && t.evidence.length > 0, "evidence skal være satt");
          assert.ok(t.evidence!.length <= 400);
        }
      });
    }
  } else {
    test(`fixture ${c.name}: ${c.description}`, () => {
      const r = runMessage(c);
      assert.equal(r.status, c.expectStatus);
      assert.equal(r.used, c.expectUsed);
      assert.deepEqual(r.trades.map(pick), c.expect);
      assert.deepEqual(r.trades.map((t) => t.seq), r.trades.map((_, i) => i + 1));
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Robusthet mot ulik tekstuttrekk (linjebrudd, tomme linjer, NBSP, CRLF, innrykk, rekkefølge)
// ---------------------------------------------------------------------------------------------
test("KRT: robust mot CRLF, tomme linjer, innrykk og NBSP som tusenskille", () => {
  const base = read("krt-masoval-sell.unpdf.txt");
  const messy = base.split("\n").map((l) => "   " + l.replace(/(\d) (\d{3})/g, "$1 $2") + "  ").join("\r\n\r\n");
  assert.deepEqual(parseKrt1500(messy).map(pick), parseKrt1500(base).map(pick));
});
test("KRT: robust mot at hele seksjon 2 er slått sammen til én linje (linjebrudd borte)", () => {
  const base = read("krt-masoval-sell.unpdf.txt");
  const lines = base.split("\n");
  const i = lines.findIndex((l) => l.startsWith("2.3.1"));
  const joined = [...lines.slice(0, i), lines.slice(i).join(" ")].join("\n");
  const got = parseKrt1500(joined);
  assert.equal(got.length, 1);
  assert.equal(got[0].quantity, 6150);
  assert.equal(got[0].price, 38.644);
  assert.equal(got[0].trade_date, "2026-12-04");
});
test("KRT: feltrekkefølge i transaksjonsblokken spiller ingen rolle", () => {
  const base = read("krt-masoval-sell.unpdf.txt").split("\n");
  const i = base.findIndex((l) => l.startsWith("2.8.1")), j = base.findIndex((l) => l.startsWith("2.9.1"));
  [base[i], base[j]] = [base[j], base[i]];
  const got = parseKrt1500(base.join("\n"));
  assert.equal(got[0].price, 38.644);
  assert.equal(got[0].trade_date, "2026-12-04");
});
test("KRT: verdi på neste linje (etikett uten ' : ') og dobbeltlinjer fra unpdf", () => {
  const txt = `KRT-1500 Skjema for melding om transaksjoner
Referansenummer: abc
1.4 Om primærinnsider
1.4.2 Fullt navn
TEST PERSON
TEST PERSON
1.4.4 Stilling/Rolle
Konsernsjef
2.1 Er dette en ny melding?
Ny melding
2.3 Den meldepliktige transaksjonen
2.3.1 Instrument : Aksje
2.4.1 Transaksjonstype :
Kjøp
2.5.1 Er transaksjonen knyttet til utøvelse av et aksjeopsjonsprogram? : Nei
2.6.1 Valuta : NOK
2.8.1 Gjennomsnittlig pris per enhet :
10,5
2.8.2 Aggregert volum : 1 000
2.9.1 Angi dato : 01.12.2026
2.11 Kommentar
Du har ikke lagt inn informasjon her`;
  const [t] = parseKrt1500(txt);
  assert.equal(t.insider_name, "TEST PERSON");
  assert.equal(t.role_class, "ceo");
  assert.equal(t.trade_type, "buy");
  assert.equal(t.price, 10.5);
  assert.equal(t.quantity, 1000);
});
test("KRT: ukjente verdier blir null, aldri 0", () => {
  const txt = `KRT-1500 Skjema
Referansenummer: x
1.4.2 Fullt navn : Ola Test
2.3.1 Instrument : Aksje
2.4.1 Transaksjonstype : Kjøp
2.5.1 Er transaksjonen knyttet til utøvelse av et aksjeopsjonsprogram? : Nei
2.6.1 Valuta : Du har ikke lagt inn informasjon her
2.8.1 Gjennomsnittlig pris per enhet : Du har ikke lagt inn informasjon her
2.8.2 Aggregert volum : 500
2.8.3 Total sum : Du har ikke lagt inn informasjon her
2.9.1 Angi dato : Du har ikke lagt inn informasjon her`;
  const [t] = parseKrt1500(txt);
  assert.equal(t.price, null);
  assert.equal(t.total_amount, null);
  assert.equal(t.currency, null);
  assert.equal(t.trade_date, null);
  assert.equal(t.confidence, "low");
  assert.equal(t.is_open_market, false); // lav sikkerhet kan ikke være «bekreftet»
});
test("KRT: tekst uten skjema gir tom liste, ikke exception", () => {
  assert.deepEqual(parseKrt1500(""), []);
  assert.deepEqual(parseKrt1500("Bare en vanlig pressemelding uten skjema."), []);
  assert.deepEqual(parseMessage({ title: "x", body: null, publishedAt: "2026-12-01T10:00:00Z", attachments: [{ text: null }, { text: "" }] }).trades, []);
});
test("normalizeLines fjerner dobbeltlinjer og NBSP", () => {
  assert.deepEqual(normalizeLines("a b\n\n\nc\nc\n d  e "), ["a b", "c", "d e"]);
});

// ---------------------------------------------------------------------------------------------
// Meldingstekst
// ---------------------------------------------------------------------------------------------
test("body: tydelig norsk setning gir medium, uten opsjonsprogram-felt", () => {
  const [t] = parseBodyFallback(
    "Kurt Test, styremedlem og primærinnsider i Test AS, har den 23. oktober 2026 kjøpt 333 116 aksjer i Test AS til en gjennomsnittlig kurs på NOK 0,632 per aksje.\n\nEtter transaksjonen eier Kurt Test og nærstående direkte og indirekte 10 253 432 aksjer i selskapet.",
    { title: "Meldepliktig handel", publishedAt: "2026-10-23T10:00:00Z", issuerName: "Test AS" },
  );
  assert.equal(t.source, "body");
  assert.equal(t.confidence, "medium");
  assert.equal(t.trade_type, "buy");
  assert.equal(t.quantity, 333116);
  assert.equal(t.price, 0.632);
  assert.equal(t.trade_date, "2026-10-23");
  assert.equal(t.holdings_after, 10253432);
  assert.equal(t.insider_name, "Kurt Test");
  assert.equal(t.role_class, "board");
  assert.equal(t.is_open_market, true);
});
test("body: manglende felt blir null og confidence low", () => {
  const [t] = parseBodyFallback("Intertrade Shipping AS har den 17.11.2026 kjøpt 20.000 aksjer i Medistim ASA.", { publishedAt: "2026-11-17T10:00:00Z" });
  assert.equal(t.quantity, 20000);
  assert.equal(t.price, null);
  assert.equal(t.currency, null);
  assert.equal(t.confidence, "low");
  assert.equal(t.is_open_market, false);
});
test("body: tildeling/program gir ikke åpen markedshandel", () => {
  const [t] = parseBodyFallback("Kari Test, CFO i Test ASA, har i dag kjøpt 1 000 aksjer i Test ASA til NOK 10 per aksje som del av aksjeprogram for ansatte.", { title: "Meldepliktig handel", publishedAt: "2026-11-17T10:00:00Z", issuerName: "Test ASA" });
  assert.equal(t.is_open_market, false);
});
test("body: ingen transaksjon gir tom liste", () => {
  assert.deepEqual(parseBodyFallback("Vi viser til tidligere melding. Ingenting nytt.", {}), []);
  assert.deepEqual(parseBodyFallback("", {}), []);
});

// ---------------------------------------------------------------------------------------------
// Dubletter og korrigeringer (reconcile)
// ---------------------------------------------------------------------------------------------
function asRecon(c: Case, id: number, publishedAt: string, corrects: number | null) {
  const r = runMessage(c);
  return {
    msg: { message_id: id, issuer_id: 1, published_at: publishedAt, corrects_message: corrects },
    trades: r.trades.map((t) => ({ ...t, message_id: id })),
  };
}
const byName = (n: string) => cases.find((c) => c.name === n)!;

test("reconcile: korrigering erstatter originalen (ekte par 687109 -> 687113)", () => {
  const orig = asRecon(byName("msg-bohus-original"), 687109, "2026-11-20T19:00:00Z", null);
  const corr = asRecon(byName("msg-correction-bohus"), 687113, "2026-11-20T19:40:00Z", 687109);
  assert.equal(orig.trades.length, 1);
  assert.equal(corr.trades.length, 1);
  const plan = planReconciliation([orig.msg, corr.msg], [...orig.trades, ...corr.trades]);
  assert.deepEqual(plan.deleteTrades, [{ message_id: 687109, seq: 1 }]);
  assert.deepEqual(plan.noTrades, [{ message_id: 687109, reason: "Erstattet av korrigering 687113" }]);
});
test("reconcile: korrigering uten handler (kun tekst) rører ikke originalen", () => {
  const orig = asRecon(byName("msg-bohus-original"), 687109, "2026-11-20T19:00:00Z", null);
  const plan = planReconciliation(
    [orig.msg, { message_id: 686819, issuer_id: 1, published_at: "2026-11-21T10:00:00Z", corrects_message: 687109 }],
    orig.trades,
  );
  assert.deepEqual(plan.deleteTrades, []);
});
test("reconcile: norsk/engelsk dublett (685020/685021) -> bare eldste beholdes", () => {
  const en = asRecon(byName("annex-equinor-sale"), 685020, "2026-10-28T13:00:00Z", null);
  const no = asRecon(byName("annex-equinor-sale-no-duplicate"), 685021, "2026-10-28T13:01:00Z", null);
  const plan = planReconciliation([no.msg, en.msg], [...no.trades, ...en.trades]);
  assert.deepEqual(plan.deleteTrades, [{ message_id: 685021, seq: 1 }]);
  assert.equal(plan.noTrades[0].message_id, 685021);
  assert.match(plan.noTrades[0].reason, /Duplikat av melding 685020/);
});
test("reconcile: ulike innsidere med samme antall/pris regnes ikke som dublett", () => {
  const t = (id: number, name: string) => ({ message_id: id, seq: 1, trade_type: "buy" as const, quantity: 441, trade_date: "2026-11-24", price: 226.59, isin: null, insider_name: name, related_entity: null });
  const msgs = [1, 2].map((id) => ({ message_id: id, issuer_id: 7, published_at: `2026-11-24T10:0${id}:00Z`, corrects_message: null }));
  assert.deepEqual(planReconciliation(msgs, [t(1, "Ivan Vindheim"), t(2, "Kristian Ellingsen")]).deleteTrades, []);
});
test("reconcile: samme handel hos ulike utstedere røres ikke", () => {
  const t = (id: number) => ({ message_id: id, seq: 1, trade_type: "buy" as const, quantity: 100, trade_date: "2026-11-24", price: 10, isin: null, insider_name: "Ola Test", related_entity: null });
  const msgs = [{ message_id: 1, issuer_id: 1, published_at: "2026-11-24T10:00:00Z", corrects_message: null }, { message_id: 2, issuer_id: 2, published_at: "2026-11-24T10:01:00Z", corrects_message: null }];
  assert.deepEqual(planReconciliation(msgs, [t(1), t(2)]).deleteTrades, []);
});
