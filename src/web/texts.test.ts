import { DICTIONARIES } from "./texts.ts";

describe("texts", () => {
  it("has every text in German and English", () => {
    const de = Object.keys(DICTIONARIES.de).sort();
    const en = Object.keys(DICTIONARIES.en).sort();
    expect(de).toEqual(en);
  });
});
