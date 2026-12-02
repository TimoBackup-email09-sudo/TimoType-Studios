export async function onRequestPost(context) {
  const apiKey = context.env.GEMINI_API_KEY;
  if (!apiKey) {
    return new Response(JSON.stringify({ error: 'GEMINI_API_KEY fehlt in Cloudflare' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  try {
    const body = await context.request.json();
    const model = body.model || 'gemini-2.5-flash';

    // Leitet fertige Gemini-Payloads direkt weiter oder baut sie aus image/mimeType/prompt zusammen
    const payload = body.contents
      ? { contents: body.contents, generationConfig: body.generationConfig }
      : {
          contents: [{
            parts: [
              { text: body.prompt || '' },
              ...(body.image ? [{
                inline_data: {
                  mime_type: body.mimeType || 'image/jpeg',
                  data: body.image
                }
              }] : [])
            ]
          }]
        };

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    );

    const data = await geminiRes.text();
    return new Response(data, {
      status: geminiRes.status,
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}
