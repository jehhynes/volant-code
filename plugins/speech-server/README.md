# Speech server

Dictate through a [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) streaming WebSocket server on your network. The page sends the microphone's audio to Volant Code's server, which passes it on, so a phone needs to reach only Volant Code. The server's C++ build, `sherpa-onnx-online-websocket-server`, is the one checked (M207 in [web-page.md](../../docs/research/web-page.md)).

## Run the server

On the computer that recognizes speech:

1. Download the build for its system from sherpa-onnx's [releases](https://github.com/k2-fsa/sherpa-onnx/releases), such as `sherpa-onnx-v2.0.4-win-x64-shared-MD-Release-no-tts.tar.bz2`, and unpack it.
2. Download and unpack a streaming model, such as NVIDIA's English Nemotron for the CPU, [sherpa-onnx-nemotron-speech-streaming-en-0.6b-160ms-int8-2026-04-25](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemotron-speech-streaming-en-0.6b-160ms-int8-2026-04-25.tar.bz2) (464 MB).
3. Start it, with `<model>` the model's folder:

   ```
   sherpa-onnx-online-websocket-server --port=6006 --num-threads=2 --tokens=<model>/tokens.txt --encoder=<model>/encoder.int8.onnx --decoder=<model>/decoder.int8.onnx --joiner=<model>/joiner.int8.onnx
   ```

The server has no sign-in and no encryption: anyone who reaches its port can use it. Let only your tailnet or this computer through its firewall.

For an NVIDIA GPU, use a `cuda` build with its CUDA and cuDNN libraries, `--provider=cuda` and a model that is not `int8`, which is slower on a GPU than on the CPU. sherpa-onnx falls back to the CPU without failing when CUDA does not load, and says so in its output.

Leave endpoint detection on, its default: at each pause of about 1.2 s the words so far become final and join the box, and later ones stay dimmed until then.

## Use it

1. In Settings › Plugins, turn on Speech server, and on its page set Address, such as `ws://gpu-pc:6006`, as the computer that runs Volant Code reaches it.
2. In Settings › Display, choose Speech server under Dictation, and save.

Words show a little after you say them, so Send, a hold's release and a question card's Send stop dictation and wait for the last ones. When Volant Code or the speech server stops answering, dictation ends and says why, with the words heard so far kept and nothing sent. Each `Dictation ended:` line in the server log gives the steps sent, how many were sent again, the slowest answer and how long the last words took.
