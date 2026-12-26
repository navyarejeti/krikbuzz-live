interface GeminiResult {
  value: unknown;
  blocked: boolean;
  outcome: string;
}

export async function generateGeminiJson(instruction: string, input: object, responseSchema: object, timeout: number): Promise<GeminiResult> {
  const unavailable = (outcome: string) => ({ value: null, blocked: false, outcome });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return unavailable('not configured');
  const model = process.env.GEMINI_MODEL || 'gemini-flash-lite-latest';
  try {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      signal: AbortSignal.timeout(timeout),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: instruction }] },
        contents: [{ parts: [{ text: JSON.stringify(input) }] }],
        generationConfig: { responseMimeType: 'application/json', responseSchema },
      }),
    });
    if (!response.ok) return unavailable(`HTTP ${response.status}`);
    const result = await response.json() as {
      promptFeedback?: { blockReason?: string };
      candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
    };
    const candidate = result.candidates?.[0];
    if (result.promptFeedback?.blockReason || candidate?.finishReason === 'SAFETY') {
      return { value: null, blocked: true, outcome: 'safety block' };
    }
    const reply = candidate?.content?.parts?.filter((part) => !part.thought).map((part) => part.text ?? '').join('');
    return reply ? { value: JSON.parse(reply), blocked: false, outcome: 'response received' } : unavailable('missing response');
  } catch {
    return unavailable('request failed or invalid response');
  }
}
