# Speech server

Dictate through a [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) streaming WebSocket server on your network. The page sends the microphone's audio to Volant Code's server, which passes it on, so a phone needs to reach only Volant Code. The server's C++ build, `sherpa-onnx-online-websocket-server`, is the one checked (M207 in [web-page.md](../../docs/research/web-page.md)).

## Run the server

On the computer that recognizes speech:

1. Download the build for its system from sherpa-onnx's [releases](https://github.com/k2-fsa/sherpa-onnx/releases), such as `sherpa-onnx-v2.0.4-win-x64-shared-MD-Release-no-tts.tar.bz2`, and unpack it.
2. Download and unpack a streaming model, such as NVIDIA's English Nemotron for the CPU, [sherpa-onnx-nemotron-speech-streaming-en-0.6b-160ms-int8-2026-04-25](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemotron-speech-streaming-en-0.6b-160ms-int8-2026-04-25.tar.bz2) (464 MB).
3. Start it, with `<model>` the model's folder:

   ```
   sherpa-onnx-online-websocket-server --port=6006 --num-threads=2 --enable-endpoint=false --decoding-method=modified_beam_search --max-active-paths=4 --tokens=<model>/tokens.txt --encoder=<model>/encoder.int8.onnx --decoder=<model>/decoder.int8.onnx --joiner=<model>/joiner.int8.onnx
   ```

Keep `--enable-endpoint=false`. With endpoint detection, its default, the server starts recognition again at each pause and loses words after it: "review it. Then restart Tailscale" came back as "review it" and "Start tail scale". The plugin settles the words at each pause itself.

It does not start by itself after a restart of the computer. On Windows, put a shortcut to the command in the folder that `shell:startup` opens; on Linux, make it a systemd user service.

### Names and technical terms

The model writes "clawed code" for Claude Code until it is told the words to expect. Put them in a text file, one name or phrase on each line, such as `hotwords.txt`, and add to the command:

```
--modeling-unit=bpe --bpe-vocab=bpe.vocab --hotwords-file=hotwords.txt --hotwords-score=1.5
```

The model does not ship `bpe.vocab`. Make it once from the model's `tokens.txt`, with Node on any computer:

```
node -e "const fs=require('fs');fs.writeFileSync('bpe.vocab',fs.readFileSync(process.argv[1],'utf8').split(/\r?\n/).map(l=>l.split(' ')).filter(([t,i])=>t&&i&&t!=='<blk>').map(([t,i])=>t+'\t'+(t==='<unk>'?0:-i)).join('\n')+'\n')" <model>/tokens.txt
```

List names and terms, not everyday words, which recognition gets worse with. A changed list needs the server started again.

### On an NVIDIA GPU

Use a `cuda` build with its CUDA and cuDNN libraries on the PATH, a model that is not `int8`, which is slower on a GPU than on the CPU, `--provider=cuda` and `--num-threads=1`: more threads spin without decoding faster. When CUDA does not load, sherpa-onnx prints `Fallback to cpu` and goes on, too slowly for speech with that model.

## Use it from any computer

Best run the speech server beside a Volant Code and set the address there as `ws://127.0.0.1:6006`. A page opened from another computer's Volant Code uses it through that one while the page is connected to both and the plugin is on in both, whichever projects it shows, so the server's port needs no opening to the network: it has no sign-in and no encryption, and anyone who reaches it can use it. A computer whose own address answers uses that; one with no address, or where nothing answers, asks the others, so computers that share settings.json can share this address. Where Volant Code does not run beside the speech server, set the address as another computer reaches it, such as `ws://gpu-pc:6006`, and let only your tailnet through its firewall.

## Use it

1. In Settings › Plugins, turn on Speech server, and on the computer that reaches the speech server set Address on its page. The others need none.
2. In Settings › Display, choose Speech server under Dictation, and save.

Words show a little after you say them, so Send, a hold's release and a question card's Send stop dictation and wait for the last ones.

- **The connection drops or Volant Code restarts:** the microphone stays on for up to 45 seconds, and what you said meanwhile goes once it is back. After a restart a word may be missing, so Send, or a hold's release, sends nothing the first time and asks you to check the text. The hold-to-talk button's own line, with the composer hidden, still ends a hold when the page goes offline.
- **A phone interrupts the microphone,** as when earbuds connect or the first resume is refused: dictation waits up to 5 seconds for it. A call that keeps it longer ends dictation.
- **Nothing is heard for 10 minutes:** the microphone turns off.
- **Anything else that stops it** says why, with the words heard so far kept and nothing sent, and writes one `Dictation ended:` line without words to the server log of the computer it went through.
