import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatCustomerRemark, matchCountryCode, parseCustomerRemark } from "../crm";

describe("formatCustomerRemark", () => {
  it("formats full default remark matching trade convention", () => {
    assert.equal(
      formatCustomerRemark({
        grade: "D",
        country: "AU",
        company: "WERK AESTHETICS",
        contactName: "Taryn McLaren",
        nickname: "Taryn",
      }),
      "D. 澳大利亚 AU-WERK AESTHETICS-Taryn McLaren-Taryn",
    );
  });

  it("omits placeholder company when companyPending is true", () => {
    assert.equal(
      formatCustomerRemark({
        grade: "S",
        country: "US",
        company: "Taryn McLaren",
        companyPending: true,
        contactName: "Taryn McLaren",
        nickname: "Taryn",
      }),
      "S. 美国 US-Taryn McLaren-Taryn",
    );
  });

  it("deduplicates nickname when identical to contactName", () => {
    assert.equal(
      formatCustomerRemark({
        grade: "A",
        country: "DE",
        company: "Bosch",
        contactName: "Max",
        nickname: "Max",
      }),
      "A. 德国 DE-Bosch-Max",
    );
  });

  it("supports custom tenant template and cleans empty placeholders", () => {
    assert.equal(
      formatCustomerRemark(
        { grade: "B", country: "GB", company: "Acme", contactName: "John Doe", nickname: "John" },
        "[{grade}] {countryCode} / {company} / {nickname}",
      ),
      "[B] GB / Acme / John",
    );
    assert.equal(
      formatCustomerRemark(
        { grade: null, country: "AU", company: "Acme", contactName: "John" },
        "{grade}. {countryCn}-{company}-{contactName}-{nickname}",
      ),
      "澳大利亚-Acme-John",
    );
  });
});

describe("matchCountryCode", () => {
  it("matches exact country names, codes, and combined country tokens", () => {
    assert.equal(matchCountryCode("AU"), "AU");
    assert.equal(matchCountryCode("澳大利亚"), "AU");
    assert.equal(matchCountryCode("澳大利亚 AU"), "AU");
    assert.equal(matchCountryCode("澳大利亚(AU)"), "AU");
    assert.equal(matchCountryCode("AU 澳大利亚"), "AU");
  });

  it("does not misclassify ordinary company names containing two-letter words", () => {
    assert.equal(matchCountryCode("IT Solutions"), null);
    assert.equal(matchCountryCode("ABC CO"), null);
    assert.equal(matchCountryCode("IN Design Studio"), null);
    assert.equal(matchCountryCode("US Steel Corp"), null);
    assert.equal(matchCountryCode("WERK AESTHETICS"), null);
  });
});

describe("parseCustomerRemark", () => {
  it("parses standard trade WeChat remark", () => {
    assert.deepEqual(parseCustomerRemark("D. 澳大利亚 AU-WERK AESTHETICS-Taryn McLaren-Taryn"), {
      grade: "D",
      country: "AU",
      company: "WERK AESTHETICS",
      contactName: "Taryn McLaren",
      nickname: "Taryn",
    });
  });

  it("parses pending-company remark and dash-prefixed grade with country", () => {
    assert.deepEqual(parseCustomerRemark("S. 澳大利亚 AU-Taryn McLaren"), {
      grade: "S",
      country: "AU",
      company: null,
      contactName: "Taryn McLaren",
      nickname: null,
    });
    assert.deepEqual(parseCustomerRemark("B-德国 DE-Bosch-Max"), {
      grade: "B",
      country: "DE",
      company: "Bosch",
      contactName: "Max",
      nickname: null,
    });
  });

  it("does not falsely strip grade or country from ordinary names", () => {
    assert.deepEqual(parseCustomerRemark("A Wang"), {
      grade: null,
      country: null,
      company: null,
      contactName: "A Wang",
      nickname: null,
    });
    assert.deepEqual(parseCustomerRemark("B-Trading"), {
      grade: null,
      country: null,
      company: "B",
      contactName: "Trading",
      nickname: null,
    });
    assert.deepEqual(parseCustomerRemark("IT Solutions-Tom"), {
      grade: null,
      country: null,
      company: "IT Solutions",
      contactName: "Tom",
      nickname: null,
    });
    assert.deepEqual(parseCustomerRemark("IT"), {
      grade: null,
      country: null,
      company: null,
      contactName: "IT",
      nickname: null,
    });
  });
});
