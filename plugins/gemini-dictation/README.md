# Gemini dictation

Dictate through Google's [Gemini live transcription](https://aistudio.google.com/docs/live-api/live-transcribe) with your own API key. Words show as you speak. The page sends the microphone's audio to Volant Code's server, which sends it to Google, so a phone needs to reach only Volant Code and never holds the key.

## Get a key

1. Open [Google AI Studio](https://aistudio.google.com/apikey) and sign in with a Google account. A work account's administrator may have turned AI Studio off.
2. Create a key in a new project. The free tier needs no billing and no Gemini subscription.

## Use it

1. In Settings › Plugins, turn on Gemini dictation. On its page, enter the API key and press the Save beside it. A linked device can enter it too.
2. List your names and terms, one on each line, such as product names, tools and people. List what is misheard, not everyday words. Save.
3. In Settings › Display, choose Gemini dictation under Dictation, and save.

## What to know

- **Privacy:** Google gets your speech and your list of terms. On the free tier it uses them, and the text, to improve its products; on a project with billing it does not. See [pricing](https://ai.google.dev/gemini-api/docs/pricing). Do not dictate customer details or private code on the free tier.
- **The key** is kept in Volant Code's database on that computer, in plain text, not in settings.json, and no page shows it again. A page opened from another connected computer that has no key uses this one's, through this computer, and counts toward its limit.
- **Limits:** the free tier allows far more a minute than one person speaks. Google lists no daily or monthly limit for it; [AI Studio](https://aistudio.google.com/rate-limit) shows your project's own. At a limit, dictation stops and says so.
- **10 minutes:** Google ends a longer dictation. The words stay, and a tap on the mic goes on.
- **Send waits** for the last words, usually under a second. When dictation breaks off, the words heard so far stay, nothing is sent, and the page says why.
