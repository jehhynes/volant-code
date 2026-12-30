# Gemini dictation

Dictate with Google's [Gemini live transcription](https://aistudio.google.com/docs/live-api/live-transcribe), using your own API key. Words show as you speak.

> Your speech and your list of terms are sent to Google. On the free tier, Google uses the speech and the terms to improve its products. On a project with billing, Google does not ([pricing](https://ai.google.dev/gemini-api/docs/pricing)). Do not dictate customer details or private code on the free tier.

## Set it up

1. Sign in to [Google AI Studio](https://aistudio.google.com/apikey) and create a key in a new project. The free tier is enough and needs no billing. If a work account cannot open AI Studio, the administrator of the account may have turned AI Studio off.
2. In Volant, open Settings › Plugins, turn on **Gemini dictation** and press the name of the plugin.
3. Enter the key and press **Save** beside the key.
4. Under **Names and terms**, list words that Gemini gets wrong, one on each line, such as product names and people. Leave out everyday words. Press **Save**.
5. In Settings › Display, select **Gemini dictation** under **Dictation**, and press **Save**.

## Notes

- **Your key** stays on the computer you entered it for, unencrypted in Volant's database. No page shows the key again. Other computers paired with that computer can use the key, and their use counts toward the limit of the key.
- **After you press Send,** Volant waits a moment for your last words. If dictation stops unexpectedly, the words so far stay in the box and nothing is sent.
- **Google ends a dictation after 10 minutes.** The words stay in the box. To continue, tap the mic.
- **If you reach a limit,** dictation stops and the page shows a message. [AI Studio](https://aistudio.google.com/rate-limit) shows your project's limits.
