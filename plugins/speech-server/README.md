# Speech server

Dictate with speech recognition that runs on a computer of your own, so your speech is never sent outside your network. The plugin uses [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), which is free. You install and start the speech server yourself, with a few downloads and one command.

## 1. Run the speech server

On the computer that recognizes speech:

1. Download the build for that computer's operating system from sherpa-onnx's [releases](https://github.com/k2-fsa/sherpa-onnx/releases), such as `sherpa-onnx-v2.0.4-win-x64-shared-MD-Release-no-tts.tar.bz2`, and unpack the build.
2. Download and unpack a streaming model, such as NVIDIA's English Nemotron for the CPU, [sherpa-onnx-nemotron-speech-streaming-en-0.6b-160ms-int8-2026-04-25](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemotron-speech-streaming-en-0.6b-160ms-int8-2026-04-25.tar.bz2) (464 MB).
3. Start the speech server, with `<model>` the model's folder:

   ```
   sherpa-onnx-online-websocket-server --port=6006 --num-threads=2 --enable-endpoint=false --decoding-method=modified_beam_search --max-active-paths=4 --tokens=<model>/tokens.txt --encoder=<model>/encoder.int8.onnx --decoder=<model>/decoder.int8.onnx --joiner=<model>/joiner.int8.onnx
   ```

Keep `--enable-endpoint=false`: without it, words after a pause are lost.

To start the speech server with the computer, on Windows put a shortcut to the command in the folder that `shell:startup` opens. On Linux, run the command as a systemd user service.

## 2. Turn on the plugin in Volant Code

1. In Settings › Plugins, turn on **Speech server** and press the name of the plugin.
2. Set the **Address**. If the speech server runs on the same computer as Volant, the address is `ws://127.0.0.1:6006`. Press **Save**.
3. In Settings › Display, select **Speech server** under **Dictation**, and press **Save**.

Dictation also works on your phone, with no setup on the phone.

> The speech server has no password and no encryption. Run the speech server on the same computer as Volant, so that no other computer has to reach the speech server. If you run the speech server on another computer, use that computer's address, such as `ws://gpu-pc:6006`, and let only your Tailscale network through the firewall of that computer.

If you run Volant on [several computers](../../docs/guide/several-computers.md), you need only one speech server. Turn on the plugin on each computer, and set the address only on the computer that runs the speech server.

## If dictation is interrupted

Words show a little after you say them, so Volant waits for the last words after you press **Send**.

- **The connection drops:** keep talking for up to 45 seconds. The words show when the connection is back. If Volant itself restarted, check the text and press **Send** again.
- **A phone call or earbuds take the microphone:** dictation continues if the microphone is available again within 5 seconds.
- **Nothing is heard for 10 minutes:** the microphone turns off.

If dictation stops for another reason, the page shows the reason. The words so far stay in the box, and nothing is sent.

## Improve the recognition

### Names and technical terms

The model does not recognize your product names: the model writes "clawed code" for Claude Code. Put the words to expect in a text file, one name or phrase on each line, such as `hotwords.txt`, and add to the command:

```
--modeling-unit=bpe --bpe-vocab=bpe.vocab --hotwords-file=hotwords.txt --hotwords-score=1.5
```

The model does not ship `bpe.vocab`. Make the file once from the model's `tokens.txt`, with Node on any computer:

```
node -e "const fs=require('fs');fs.writeFileSync('bpe.vocab',fs.readFileSync(process.argv[1],'utf8').split(/\r?\n/).map(l=>l.split(' ')).filter(([t,i])=>t&&i&&t!=='<blk>').map(([t,i])=>t+'\t'+(t==='<unk>'?0:-i)).join('\n')+'\n')" <model>/tokens.txt
```

List only names and terms; everyday words make recognition worse. After changing the list, restart the server.

### On an NVIDIA GPU

- Use a `cuda` build, with its CUDA and cuDNN libraries on the PATH.
- Use a model that is not `int8`; those are slower on a GPU.
- Add `--provider=cuda`, and set `--num-threads=1`.

If the speech server prints `Fallback to cpu`, CUDA did not load, and recognition will be too slow.
