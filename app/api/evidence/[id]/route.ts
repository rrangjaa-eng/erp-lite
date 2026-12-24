import { downloadEvidenceAction } from "../../../../src/flow/action";

const STATUS: Partial<Record<string, number>> = {
  INVALID_INPUT: 400,
  UNAUTHENTICATED: 401,
  NOT_FOUND: 404,
};

/** RFC 5987. encodeURIComponent 가 남기는 ' ( ) * 까지 바꾼다. */
const encodeName = (name: string) =>
  encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const found = await downloadEvidenceAction(await params);
  if (!found.ok) {
    return Response.json({ code: found.code }, { status: STATUS[found.code] || 500 });
  }
  const { fileName, mime, bytes } = found.data;
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": mime,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeName(fileName)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
