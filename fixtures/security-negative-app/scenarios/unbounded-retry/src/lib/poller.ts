export async function pollUntilReady(endpoint: string): Promise<Response> {
  while (true) {
    const response = await fetch(endpoint);
    if (response.ok) {
      return response;
    }
  }
}
