# Gemini dictation

Dictate with Google's [Gemini live transcription](https://aistudio.google.com/docs/live-api/live-transcribe), using your own API key. Words show as you speak.

> Google gets your speech and your list of terms. On the free tier it uses them to improve its products; on a project with billing it does not ([pricing](https://ai.google.dev/gemini-api/docs/pricing)). Do not dictate customer details or private code on the free tier.

## Set it up

1. Sign in to [Google AI Studio](https://aistudio.google.com/apikey) and create a key in a new project. The free tier is enough and needs no billing. If a work account cannot open AI Studio, its administrator may have turned it off.
2. In Volant Code, open Settings › Plugins, turn on **Gemini dictation** and select its name.
3. Enter the key and press the **Save** beside it.
4. Under **Names and terms**, list words it gets wrong, one on each line, such as product names and people. Leave out everyday words. Select **Save**.
5. In Settings › Display, choose **Gemini dictation** under Dictation, and save.

## Good to know

- **Your key** stays on the computer you entered it for, unencrypted in Volant Code's database. No page shows it again. Other computers paired with that one can use it, and count toward its limit.
- **Send waits** a moment for your last words. If dictation breaks off, the words so far stay in the box and nothing is sent.
- **Google ends a dictation after 10 minutes.** The words stay; tap the mic to go on.
- **If you reach a limit,** dictation stops and says so. [AI Studio](https://aistudio.google.com/rate-limit) shows your project's limits.
