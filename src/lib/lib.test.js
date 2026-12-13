import { describe, expect, it } from "vitest";
import { toCsv } from "./csv";
import { financialYear, financialYearLabel, formatBytes, initials, safeUrl, splitList } from "./format";
import { FORMS, allFields, emptyValues, isRequired, isVisible, validateField, validateStep } from "./formSchemas";
import options from "./options";
import { change, currentPeriod, formatPeriod, previousPeriod, recentPeriods } from "./reviews";

const field = (name) => allFields(FORMS["pre-incubation"]).find((f) => f.name === name);
const file = (name, size = 100) => ({ name, size });

describe("validateField", () => {
  it("reports required text, select and radio fields", () => {
    expect(validateField(field("name"), "", {})).toBe("Full name is required");
    expect(validateField(field("sector"), "", {})).toMatch(/Choose an option/);
    expect(validateField(field("gender"), "", {})).toBeNull();
  });

  it("validates email and phone formats like the API", () => {
    expect(validateField(field("email"), "not-an-email", {})).toMatch(/valid email/);
    expect(validateField(field("email"), "a@b.co", {})).toBeNull();
    expect(validateField(field("contact_number"), "12345", {})).toMatch(/valid phone/);
    expect(validateField(field("contact_number"), "+91 98765-43210", {})).toBeNull();
  });

  it("accepts bare domains but rejects non-web URL schemes", () => {
    expect(validateField(field("website_url"), "greenloop.in", {})).toBeNull();
    expect(validateField(field("website_url"), "javascript:alert(1)", {})).toMatch(/http/);
    expect(validateField(field("website_url"), "not a url", {})).toMatch(/valid web address/);
  });

  it("rejects future dates for past-only fields", () => {
    expect(validateField(field("dob"), "2999-01-01", {})).toMatch(/future/);
  });

  it("checks file type and size", () => {
    expect(validateField(field("pitch_deck"), null, {})).toMatch(/Attach/);
    expect(validateField(field("pitch_deck"), file("deck.exe"), {})).toMatch(/PDF/);
    expect(validateField(field("pitch_deck"), file("deck.pdf", 25 * 1024 * 1024), {})).toMatch(/smaller than/);
    expect(validateField(field("pitch_deck"), file("Deck.PDF"), {})).toBeNull();
  });
});

describe("conditional fields", () => {
  it("only shows and requires registration details for registered companies", () => {
    const unregistered = { company_type: "Not Registered" };
    const registered = { company_type: "Private Limited" };
    expect(isVisible(field("cin"), unregistered)).toBe(false);
    expect(isVisible(field("cin"), registered)).toBe(true);
    expect(isRequired(field("certificate"), unregistered)).toBe(false);
    expect(isRequired(field("certificate"), registered)).toBe(true);
    expect(validateField(field("cin"), "x".repeat(500), unregistered)).toBeNull();
  });
});

describe("form definitions", () => {
  it("only offers options the API accepts", () => {
    expect(field("sector").options).toEqual(options.sectors);
    expect(field("company_type").options).toEqual(options.companyTypes);
  });

  it("starts with empty values for every non-file field", () => {
    const values = emptyValues(FORMS.incubation);
    expect(values.program_types).toEqual([]);
    expect(values.startup_name).toBe("");
    expect("pitch_deck" in values).toBe(false);
  });

  it("validates a whole step at once", () => {
    const step = FORMS.internship.steps[0];
    const errors = validateStep(step, emptyValues(FORMS.internship), {});
    expect(Object.keys(errors)).toEqual(["name", "email", "phone", "department", "year_of_study", "hosteller_status"]);
  });
});

describe("toCsv", () => {
  it("quotes values, adds a BOM and neutralises formula injection", () => {
    const csv = toCsv(
      [
        { key: "name", label: "Name" },
        { key: "note", label: "Note", value: (r) => r.note.toUpperCase() },
      ],
      [{ name: '=HYPERLINK("x")', note: 'say "hi"' }],
    );
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const [, row] = csv.slice(1).split("\r\n");
    expect(row).toBe(`"'=HYPERLINK(""x"")","SAY ""HI"""`);
  });
});

describe("format helpers", () => {
  it("only treats http(s) values as links", () => {
    expect(safeUrl("https://aic.example")).toBe("https://aic.example");
    expect(safeUrl("javascript:alert(1)")).toBeNull();
  });

  it("formats sizes and initials", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(3 * 1024 * 1024)).toBe("3.0 MB");
    expect(initials("asha verma rao")).toBe("AV");
  });

  it("places dates in the April–March financial year", () => {
    expect(financialYear("2026-03-31")).toBe(2025);
    expect(financialYear("2026-04-01")).toBe(2026);
    expect(financialYear("")).toBeNull();
    expect(financialYearLabel(2026)).toBe("FY 2026–27");
    expect(financialYearLabel(2099)).toBe("FY 2099–00");
  });

  it("splits stored multi-choice values", () => {
    expect(splitList("CSR / funding, Mentorship")).toEqual(["CSR / funding", "Mentorship"]);
    expect(splitList("")).toEqual([]);
    expect(splitList(["A"])).toEqual(["A"]);
  });

  it("validates rupee amounts like the API", () => {
    const amount = { name: "amount", label: "Amount (₹)", type: "amount" };
    expect(validateField(amount, "₹25,00,000", {})).toBeNull();
    expect(validateField(amount, "1200.50", {})).toBeNull();
    expect(validateField(amount, "lots", {})).toMatch(/must be a number/);
    expect(validateField(amount, "-5", {})).toMatch(/must be a number/);
  });
});

describe("monthly review helpers", () => {
  it("works out previous months across a year boundary", () => {
    expect(previousPeriod("2026-01")).toBe("2025-12");
    expect(previousPeriod("2026-11")).toBe("2026-10");
  });

  it("lists recent months newest first", () => {
    expect(recentPeriods(3, new Date(2026, 0, 15))).toEqual(["2026-01", "2025-12", "2025-11"]);
    expect(currentPeriod(new Date(2026, 11, 31))).toBe("2026-12");
  });

  it("names months", () => {
    expect(formatPeriod("2026-11")).toBe("November 2026");
    expect(formatPeriod("2026-11", true)).toMatch(/^Nov/);
    expect(formatPeriod("bad")).toBe("bad");
  });

  it("calculates month-on-month change only when both figures are numbers", () => {
    expect(change("120", "100")).toBe(20);
    expect(change("50", "100")).toBe(-50);
    expect(change("", "100")).toBeNull();
    expect(change("10", "0")).toBeNull();
    expect(change("0", "0")).toBe(0);
  });
});
