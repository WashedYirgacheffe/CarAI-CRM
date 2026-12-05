import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildInitialPayload,
  computeAudioLevel,
  decodeServerFrame,
  downsampleToPcm16,
  encodeAudioRequest,
  encodeFullClientRequest,
  formatVoiceDuration,
  gunzipBytes,
  gzipBytes,
  mergeTranscript,
  VOLC_COMPRESS_GZIP,
  VOLC_COMPRESS_NONE,
  VOLC_FLAG_NEG_WITH_SEQUENCE,
  VOLC_FLAG_NO_SEQUENCE,
  VOLC_FLAG_POS_SEQUENCE,
  VOLC_MSG_AUDIO_ONLY_REQUEST,
  VOLC_MSG_FULL_CLIENT_REQUEST,
  VOLC_MSG_FULL_SERVER_RESPONSE,
  VOLC_MSG_SERVER_ERROR_RESPONSE,
  VOLC_SERIALIZE_JSON,
} from "../volc-asr";

function buildServerFrame(opts: {
  msgType: number;
  flags: number;
  serialization: number;
  compression: number;
  intField?: number;
  payload: Uint8Array;
}): Uint8Array {
  const hasInt = opts.intField !== undefined;
  const out = new Uint8Array(4 + (hasInt ? 4 : 0) + 4 + opts.payload.byteLength);
  const view = new DataView(out.buffer);
  out[0] = 0x11;
  out[1] = (opts.msgType << 4) | opts.flags;
  out[2] = (opts.serialization << 4) | opts.compression;
  out[3] = 0x00;
  let offset = 4;
  if (hasInt) {
    if (opts.msgType === VOLC_MSG_SERVER_ERROR_RESPONSE) {
      view.setUint32(offset, opts.intField!, false);
    } else {
      view.setInt32(offset, opts.intField!, false);
    }
    offset += 4;
  }
  view.setUint32(offset, opts.payload.byteLength, false);
  offset += 4;
  out.set(opts.payload, offset);
  return out;
}

describe("Volcengine SAUC v3 binary protocol", () => {
  it("builds valid initial JSON payload with double-serialized hotwords context", () => {
    const payload = buildInitialPayload({
      uid: "u_123",
      hotwords: ["PI", "FOB", "询盘"],
      boostingTableId: "tbl_01",
    });

    assert.equal(payload.user.uid, "u_123");
    assert.deepEqual(payload.audio, { format: "pcm", codec: "raw", rate: 16000, bits: 16, channel: 1 });
    assert.equal(payload.request.model_name, "bigmodel");
    assert.equal(payload.request.enable_itn, true);
    assert.equal(payload.request.enable_punc, true);
    assert.equal(payload.request.show_utterances, true);
    assert.equal(payload.request.corpus?.boosting_table_id, "tbl_01");
    assert.deepEqual(JSON.parse(payload.request.corpus!.context), {
      hotwords: [{ word: "PI" }, { word: "FOB" }, { word: "询盘" }],
    });
  });

  it("encodes FullClientRequest with gzipped JSON payload and sequence=1", async () => {
    const payload = buildInitialPayload({ uid: "u_1" });
    const frame = await encodeFullClientRequest(payload, 1);
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);

    assert.equal(frame[0], 0x11);
    assert.equal(frame[1], (VOLC_MSG_FULL_CLIENT_REQUEST << 4) | VOLC_FLAG_POS_SEQUENCE);
    assert.equal(frame[2], (VOLC_SERIALIZE_JSON << 4) | VOLC_COMPRESS_GZIP);
    assert.equal(frame[3], 0x00);
    assert.equal(view.getInt32(4, false), 1);

    const payloadSize = view.getUint32(8, false);
    assert.equal(frame.byteLength, 12 + payloadSize);

    const unzipped = await gunzipBytes(frame.subarray(12));
    const decoded = JSON.parse(new TextDecoder().decode(unzipped));
    assert.equal(decoded.user.uid, "u_1");
    assert.equal(decoded.audio.rate, 16000);
  });

  it("encodes normal and final AudioOnlyRequest frames with signed sequence", async () => {
    const pcm = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const mid = await encodeAudioRequest(pcm, 2, false, { compress: false });
    const midView = new DataView(mid.buffer);
    assert.equal(mid[1], (VOLC_MSG_AUDIO_ONLY_REQUEST << 4) | VOLC_FLAG_POS_SEQUENCE);
    assert.equal(mid[2], VOLC_COMPRESS_NONE);
    assert.equal(midView.getInt32(4, false), 2);
    assert.equal(midView.getUint32(8, false), 8);
    assert.deepEqual([...mid.subarray(12)], [1, 2, 3, 4, 5, 6, 7, 8]);

    const last = await encodeAudioRequest(new Uint8Array(0), 3, true);
    const lastView = new DataView(last.buffer);
    assert.equal(last[1], (VOLC_MSG_AUDIO_ONLY_REQUEST << 4) | VOLC_FLAG_NEG_WITH_SEQUENCE);
    assert.equal(lastView.getInt32(4, false), -3);
    assert.equal(lastView.getUint32(8, false), 0);
    assert.equal(last.byteLength, 12);
  });

  it("decodes gzipped provisional and final server responses", async () => {
    const jsonBytes = new TextEncoder().encode(
      JSON.stringify({
        result: {
          text: "帮我查一下 Acme 的 PI",
          utterances: [
            { text: "帮我查一下", definite: true },
            { text: " Acme 的 PI", definite: false },
          ],
        },
      }),
    );
    const { data: gz } = await gzipBytes(jsonBytes);
    const provisionalFrame = buildServerFrame({
      msgType: VOLC_MSG_FULL_SERVER_RESPONSE,
      flags: VOLC_FLAG_POS_SEQUENCE,
      serialization: VOLC_SERIALIZE_JSON,
      compression: VOLC_COMPRESS_GZIP,
      intField: 4,
      payload: gz,
    });

    const parsed = await decodeServerFrame(provisionalFrame);
    assert.equal(parsed.kind, "result");
    if (parsed.kind === "result") {
      assert.equal(parsed.sequence, 4);
      assert.equal(parsed.isLast, false);
      assert.equal(parsed.text, "帮我查一下 Acme 的 PI");
      assert.equal(parsed.definite, false);
    }

    const finalJson = new TextEncoder().encode(
      JSON.stringify({
        result: {
          text: "帮我查一下 Acme 的 PI。",
          utterances: [{ text: "帮我查一下 Acme 的 PI。", definite: true }],
        },
      }),
    );
    const finalFrame = buildServerFrame({
      msgType: VOLC_MSG_FULL_SERVER_RESPONSE,
      flags: VOLC_FLAG_NEG_WITH_SEQUENCE,
      serialization: VOLC_SERIALIZE_JSON,
      compression: VOLC_COMPRESS_NONE,
      intField: -5,
      payload: finalJson,
    });

    const parsedFinal = await decodeServerFrame(finalFrame);
    assert.equal(parsedFinal.kind, "result");
    if (parsedFinal.kind === "result") {
      assert.equal(parsedFinal.sequence, -5);
      assert.equal(parsedFinal.isLast, true);
      assert.equal(parsedFinal.definite, true);
      assert.equal(parsedFinal.text, "帮我查一下 Acme 的 PI。");
    }

    const noSeqFrame = buildServerFrame({
      msgType: VOLC_MSG_FULL_SERVER_RESPONSE,
      flags: VOLC_FLAG_NO_SEQUENCE,
      serialization: VOLC_SERIALIZE_JSON,
      compression: VOLC_COMPRESS_NONE,
      payload: finalJson,
    });
    const parsedNoSeq = await decodeServerFrame(noSeqFrame);
    assert.equal(parsedNoSeq.kind, "result");
    if (parsedNoSeq.kind === "result") {
      assert.equal(parsedNoSeq.sequence, undefined);
      assert.equal(parsedNoSeq.text, "帮我查一下 Acme 的 PI。");
    }
  });

  it("decodes server error frames into friendly Chinese messages", async () => {
    const errPayload = new TextEncoder().encode(JSON.stringify({ message: "invalid auth token" }));
    const errFrame = buildServerFrame({
      msgType: VOLC_MSG_SERVER_ERROR_RESPONSE,
      flags: VOLC_FLAG_NO_SEQUENCE,
      serialization: VOLC_SERIALIZE_JSON,
      compression: VOLC_COMPRESS_NONE,
      intField: 45000010,
      payload: errPayload,
    });

    const parsed = await decodeServerFrame(errFrame);
    assert.equal(parsed.kind, "error");
    if (parsed.kind === "error") {
      assert.equal(parsed.code, 45000010);
      assert.match(parsed.message, /鉴权失败/);
    }
  });
});

describe("Audio resampling and transcript helpers", () => {
  it("downsamples 48kHz to 16kHz PCM16 with averaging", () => {
    // 6 samples at 48kHz -> 2 samples at 16kHz: avg(0.3,0.6,0.9)=0.6, avg(-0.5,-0.5,-0.5)=-0.5
    const input = new Float32Array([0.3, 0.6, 0.9, -0.5, -0.5, -0.5]);
    const out = downsampleToPcm16(input, 48000, 16000);
    assert.equal(out.length, 2);
    assert.ok(Math.abs(out[0] - Math.round(0.6 * 0x7fff)) <= 2);
    assert.ok(Math.abs(out[1] - Math.round(-0.5 * 0x8000)) <= 2);
  });

  it("preserves length at native 16kHz and clamps out-of-range samples", () => {
    const out = downsampleToPcm16(new Float32Array([1.5, -1.5, 0]), 16000, 16000);
    assert.deepEqual([...out], [32767, -32768, 0]);
  });

  it("computes normalized audio level and merges transcripts cleanly", () => {
    assert.equal(computeAudioLevel(new Float32Array(128)), 0);
    assert.ok(computeAudioLevel(new Float32Array(128).fill(0.2)) > 0.5);

    assert.equal(mergeTranscript("", "帮我查报价单"), "帮我查报价单");
    assert.equal(mergeTranscript("查一下", "最近的询盘"), "查一下最近的询盘");
    assert.equal(mergeTranscript("check Acme", "PI status"), "check Acme PI status");
    assert.equal(mergeTranscript("已有内容 ", "继续说"), "已有内容 继续说");
    assert.equal(formatVoiceDuration(65), "1:05");
  });
});
