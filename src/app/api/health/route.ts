import { connection } from "next/server";
import { getProviderHealth } from "@/lib/llm/providers";

export async function GET() {
  await connection();
  const health = getProviderHealth();
  return Response.json(
    {
      status: "ok",
      ...health,
      byokSupported: true,
      limits: {
        synthRequestsPer10Min: 25,
        criticRequestsPer10Min: 12,
        maxRepairIterations: 3,
        maxCriticWavBytes: 256 * 1024,
      },
    },
    {
      headers: { "Cache-Control": "no-store" },
    },
  );
}
