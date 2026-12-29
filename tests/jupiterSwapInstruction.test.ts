import { afterEach, expect, it, vi } from "vitest";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";

import {
  getJupiterSwapInstruction,
  JupiterApiVersion,
  type JupiterQuoteResponse,
} from "../src";

afterEach(() => vi.unstubAllGlobals());

it("reports why Jupiter API v1 refuses a swap instruction request", async () => {
  vi.stubGlobal(
    "fetch",
    async () => new Response("Invalid API key", { status: 401 }),
  );

  await expect(
    getJupiterSwapInstruction(
      SYSTEM_PROGRAM_ADDRESS,
      {} as JupiterQuoteResponse,
      { jupiterApiVersion: JupiterApiVersion.V1 },
    ),
  ).rejects.toThrow("Jupiter swap instruction failed (401): Invalid API key");
});
