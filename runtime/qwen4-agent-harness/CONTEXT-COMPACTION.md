# Local Qwen4 automatic compaction

The shipped DSH base already mounts `compaction-basic` with automatic compaction
enabled. It was never necessary to install another compaction plugin.

The previous defaults use a 65536-token headroom and a 65536-token summary output
cap. With the local model's W=131072 and O=32768, the trigger is:

`floor(min(W * 0.8, W - O - 65536)) = 32768`.

That is an early trigger with a large summary generation budget, not an absence
of automatic compaction. Summary calls also cost local inference time. The
normal output cap of 32768 does not replace the summarizer's independent cap.

`dsh-qwen4.patch.yml` configures dynamic automatic compaction driven by `DSH_CONTEXT_WINDOW` and `DSH_COMPACTION_THRESHOLD_RATIO` (default `0.8`, i.e., **80%**):

- auto: true
- thresholdRatio: `0.8` default -> triggers at ~80% of context capacity (104,857 input tokens at 128K; proportionally at 16K–256K), while scaling step output cap (`14%` up to `32768`) and `headroomTokens` (`6%` up to `16384`) so `BasicCompactionEngine` (`resolveCompactSpec`) genuinely reaches 80% before compacting
- retainTokens: 8192 recent tokens kept verbatim at 128K (`floor(W / 16)` at smaller windows)
- maxTokens: 16384 for summary generation at 128K (`floor(W / 8)` at smaller windows)

The 128K model window and normal 32K answer cap are unchanged. This policy allows
more history before compaction while retaining a shorter recent tail. It is a
starting point, not proof of a speed improvement. Summarization is lossy; durable
facts and work artifacts should still be written to files. A summary hitting its
output cap can fail; the cap does not guarantee a usable summary.

Validation: actual installed BasicCompactionEngine.Config accepted the parsed
YAML; calculated threshold=49152, retention=8192, summary cap=16384. No synthetic
long context or live-session mutation was performed during this diagnosis.

Both desktop and CLI launch new headless processes per submitted task and read
this patch. Existing running tasks keep their old loaded settings; the next task
uses the new policy without restarting Basalt. Do not edit stored session data
or kill the inference engine just to apply this configuration.

## Missing progress visibility

In DSH 0.2.2-rc.5, `dsh-headless/src/json-stream.ts` projects committed turn/step,
text, tool and final events, but not `compaction/start` or `compaction/end`.
Therefore both custom front ends can appear silent during compaction. Absence of
visible steps is not evidence of a deadlock. The server was actively generating
during this investigation, including a request with a 65536 output cap; that is
consistent with the default summarizer, but does not by itself identify the
request's originating session.

The UI still lacks explicit compaction progress and live context occupancy.
Those require a real event bridge; do not label an arbitrary waiting interval as
"compacting". Likewise, the custom chat/CLI wrappers do not implement the official
chat command dispatch: typing `/compact` here is not a verified manual compaction
operation, even though the official DSH command plugin is loaded.
