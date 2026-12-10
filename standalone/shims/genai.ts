// The standalone build never calls Gemini (no API key); briefings use the local fallback.
export class GoogleGenAI {
  constructor() {
    throw new Error('Gemini is not available in the standalone build.');
  }
}
