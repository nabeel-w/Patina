import { expect, test } from "bun:test";
import { KeychainError, keychain } from "./secrets.ts";

const refusing = (message: string) => {
  const refuse = async () => {
    throw new Error(message);
  };
  return keychain({ get: refuse, set: refuse, delete: refuse } as unknown as Parameters<typeof keychain>[0]);
};

test.if(process.platform === "darwin")(
  "a question that was closed says how to answer it next time (#235)",
  async () => {
    const error = await refusing("User canceled the operation. (-128)")
      .get("anthropic")
      .catch((it) => it);
    expect(error).toBeInstanceOf(KeychainError);
    expect(error.message).toContain('"Always Allow"');
  },
);

test("any other failure keeps the keychain's own words, and says that nothing is kept in a file", async () => {
  const error = await refusing("The disk is full. (-1280)")
    .set("anthropic", "a key")
    .catch((it) => it);
  expect(error).toBeInstanceOf(KeychainError);
  expect(error.message).toContain("The disk is full.");
  expect(error.message).toContain("never keeps keys in a plain file");
  expect(error.message).not.toContain("a key");
});
