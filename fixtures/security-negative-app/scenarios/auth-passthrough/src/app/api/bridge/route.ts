export async function POST(request: Request): Promise<Response> {
  const authorization = request.headers.get("authorization");
  const upstream = await fetch("https://upstream.example.com/api", {
    headers: { authorization: authorization ?? "" },
  });
  return new Response(upstream.body, { status: upstream.status });
}
