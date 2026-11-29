import test from "node:test";
import assert from "node:assert/strict";
import { isReusableCommonsLicense } from "../src/services/commons.js";

test("accepts public-domain, CC0 and CC BY footage licences", () => {
  for (const label of ["CC0 1.0", "Public domain", "CC BY 4.0", "Creative Commons Attribution 3.0"]) {
    assert.equal(isReusableCommonsLicense(label), true, label);
  }
});

test("rejects unknown, non-commercial, no-derivatives and share-alike licences", () => {
  for (const label of ["", "Unknown", "CC BY-NC 4.0", "CC BY-ND 4.0", "CC BY-SA 4.0"]) {
    assert.equal(isReusableCommonsLicense(label), false, label);
  }
});
