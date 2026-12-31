// Temporarily block the AI comparison lab and Gemini connectivity test.
export const config = {
  matcher: ['/search-lab/:path*', '/api/search-lab/:path*', '/api/gemini-test'],
};

export function proxy() {
  return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
}
