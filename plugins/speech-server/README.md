# Speech server

Dictate with speech recognition that runs on a computer of your own, so your voice never leaves your network. It uses [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), which is free. You install and start it yourself; that takes a few downloads and one command.

## 1. Run the speech server

On the computer that recognizes speech:

1. Download the build for its system from sherpa-onnx's [releases](https://github.com/k2-fsa/sherpa-onnx/releases), such as `sherpa-onnx-v2.0.4-win-x64-shared-MD-Release-no-tts.tar.bz2`, and unpack it.
2. Download and unpack a streaming model, such as NVIDIA's English Nemotron for the CPU, [sherpa-onnx-nemotron-speech-streaming-en-0.6b-160ms-int8-2026-04-25](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemotron-speech-streaming-en-0.6b-160ms-int8-2026-04-25.tar.bz2) (464 MB).
3. Start it, with `<model>` the model's folder:

   ```
   sherpa-onnx-online-websocket-server --port=6006 --num-threads=2 --enable-endpoint=false --decoding-method=modified_beam_search --max-active-paths=4 --tokens=<model>/tokens.txt --encoder=<model>/encoder.int8.onnx --decoder=<model>/decoder.int8.onnx --joiner=<model>/joiner.int8.onnx
   ```

Keep `--enable-endpoint=false`: without it, words after a pause get lost.

To start it with the computer, on Windows put a shortcut to the command in the folder that `shell:startup` opens, and on Linux make it a systemd user service.

## 2. Turn it on in Volant Code

1. In Settings › Plugins, turn on **Speech server** and select its name.
2. Set its **Address**. If the speech server runs on the same computer as Volant Code, that is `ws://127.0.0.1:6006`. Save.
3. In Settings › Display, choose **Speech server** under Dictation, and save.

It works on your phone too, with nothing to set up there.

> The speech server has no password and no encryption. Run it on the same computer as Volant Code, so that nothing else has to reach it. If you run it elsewhere, use that computer's address, such as `ws://gpu-pc:6006`, and let only your Tailscale network through its firewall.

If you run Volant Code on [several computers](../../docs/guide/several-computers.md), one speech server serves them all: turn the plugin on on each, and set the address only on the one beside the speech server.

## If something interrupts it

Words show a little after you say them, so Send waits for the last ones.

- **The connection drops:** keep talking for up to 45 seconds. What you said arrives once it is back. If Volant Code itself restarted, check the text and press Send again.
- **A phone call or earbuds take the microphone:** dictation goes on if it gets the microphone back within 5 seconds.
- **Nothing is heard for 10 minutes:** the microphone turns off.

If dictation stops for another reason, the page says why. The words so far stay in the box, and nothing is sent.

## Make it better

### Names and technical terms

The model does not know your product names: it writes "clawed code" for Claude Code. Put the words to expect in a text file, one name or phrase on each line, such as `hotwords.txt`, and add to the command:

```
--modeling-unit=bpe --bpe-vocab=bpe.vocab --hotwords-file=hotwords.txt --hotwords-score=1.5
```

The model does not ship `bpe.vocab`. Make it once from the model's `tokens.txt`, with Node on any computer:

```
node -e "const fs=require('fs');fs.writeFileSync('bpe.vocab',fs.readFileSync(process.argv[1],'utf8').split(/\r?\n/).map(l=>l.split(' ')).filter(([t,i])=>t&&i&&t!=='<blk>').map(([t,i])=>t+'\t'+(t==='<unk>'?0:-i)).join('\n')+'\n')" <model>/tokens.txt
```

List only names and terms; everyday words make recognition worse. After changing the list, restart the server.

### On an NVIDIA GPU

- Use a `cuda` build, with its CUDA and cuDNN libraries on the PATH.
- Use a model that is not `int8`; those are slower on a GPU.
- Add `--provider=cuda`, and set `--num-threads=1`.

If it prints `Fallback to cpu`, CUDA did not load, and it will be too slow.
