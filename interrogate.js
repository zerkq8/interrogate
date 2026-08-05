// دالة Vercel Serverless — تحلّ محل server.js عند النشر على Vercel.
// Vercel يكتشف أي ملف داخل مجلد /api تلقائياً ويحوّله إلى نقطة نهاية (endpoint)
// بنفس اسم الملف، أي أن هذا الملف سيعمل تلقائياً على المسار: /api/interrogate

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    res.status(500).json({ error: 'ANTHROPIC_API_KEY غير مضبوط في إعدادات المشروع على Vercel.' });
    return;
  }

  const { system, messages } = req.body || {};
  if (!system || !Array.isArray(messages)) {
    res.status(400).json({ error: 'طلب غير صالح: system و messages مطلوبان.' });
    return;
  }

  try {
    const upstream = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 1000,
        system,
        messages,
      }),
    });

    const data = await upstream.json();
    if (!upstream.ok) {
      console.error('Anthropic API error:', data);
      res.status(upstream.status).json({ error: data });
      return;
    }
    res.status(200).json(data);
  } catch (err) {
    console.error('Proxy error:', err);
    res.status(500).json({ error: 'تعذّر الاتصال بواجهة الذكاء الاصطناعي.' });
  }
};
