// Wording for the first-run consent screen (popup + options page).
//
// This is the "prominent disclosure" the Chrome Web Store User Data policy
// requires before any data is read. Text is from the legal draft in
// docs/publishing/legal/chrome-web-store-privacy-practices.md §6 — keep the
// two in sync with the privacy policy at PRIVACY_URL. If the substance
// changes (new site, new data type), bump CONSENT_VERSION in consent-state.ts so
// existing users are asked again.

export const PRIVACY_URL = 'https://trytokenomics.com/privacy';

export const CONSENT_COPY = {
  title: 'Before Tokenomics starts',
  lede:
    'Tokenomics shows how much of your AI plan you’ve used. To do that, while you are signed in to a supported service, it will:',
  points: [
    'Use your existing sign-in on that service (your browser’s cookies, or an access token the service gives your browser) only to ask that service for your own usage numbers.',
    'Save usage numbers and settings on this computer, in your browser’s extension storage. An API key you choose to paste is saved encrypted, though someone with full access to your browser profile could still recover it. Sign-in tokens for ElevenLabs and Leonardo are kept in memory only and are gone when you quit the browser. You can delete everything by uninstalling or with “Stop reading and delete my data” in settings.',
    'On suno.com, read the short-lived sign-in token that suno.com keeps in a browser cookie, use it once to request your credit balance, and not save it.',
    'On chatgpt.com, ask ChatGPT for your usage numbers with your session’s access token. It also notes the time and model of each message you send, to estimate usage when exact numbers aren’t available. It never reads the text of your messages.',
    'If you have the Tokenomics Mac app, send your usage numbers (never your tokens) to it on this computer.',
  ],
  footer:
    'Nothing is sent to the developer or to any server other than the AI service you are signed in to. ' +
    'Supported services: Claude, ChatGPT, Gemini, Midjourney, ElevenLabs, Grok, Perplexity, Leonardo, Suno, Udio. ' +
    'Tokenomics is not affiliated with these services.',
  agree: 'Agree and turn on',
  decline: 'No thanks',
  privacyLink: 'Privacy policy',
} as const;
