export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request)

    const target = new URL(request.url)
    target.protocol = 'https:'
    target.host = 'ebook-api.ninhlh.workers.dev'

    const headers = new Headers(request.headers)
    headers.delete('host')
    headers.set('Origin', 'https://ebook-app-7mz.pages.dev')

    const response = await fetch(target.toString(), {
      method: request.method,
      headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      redirect: 'manual'
    })

    const proxied = new Headers(response.headers)
    proxied.delete('set-cookie')
    const cookies = response.headers.getSetCookie?.() ?? []
    for (const cookie of cookies) proxied.append('Set-Cookie', cookie)
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: proxied })
  }
}
