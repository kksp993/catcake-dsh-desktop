"""Sample local Basalt and Windows counters, without saving any chat content."""

import concurrent.futures
import argparse
import csv
from datetime import datetime
import json
import os
from pathlib import Path
import statistics
import subprocess
import time
from urllib.request import build_opener, ProxyHandler, Request

import psutil


ENDPOINT = "http://127.0.0.1:18180"
HTTP = build_opener(ProxyHandler({}))
GPU_FIELDS = (
    "utilization.gpu", "utilization.memory", "memory.used", "power.draw", "temperature.gpu",
    "clocks.sm", "clocks.mem", "clocks_event_reasons.sw_power_cap", "clocks_event_reasons.hw_thermal_slowdown",
    "clocks_event_reasons.sw_thermal_slowdown", "enforced.power.limit", "pcie.link.gen.current", "pcie.link.width.current",
)
GPU_LABELS = ("gpu_pct", "gpu_mem_busy_pct", "vram_mib", "gpu_watts", "gpu_c", "sm_mhz", "mem_mhz", "power_cap",
              "hw_thermal_slowdown", "sw_thermal_slowdown", "gpu_limit_watts", "pcie_gen", "pcie_width")
REQUEST_FIELDS = (
    "id", "prompt_tokens", "reused", "output_tokens", "prompt_ms", "decode_tok_s", "ttft_s",
    "hit_rate", "pcie_share", "ssd_share", "drafts_accepted", "drafts_offered", "draft_len", "finish",
)


def request_json(route, body=None, timeout=3):
    payload = None if body is None else json.dumps(body).encode("utf-8")
    request = Request(ENDPOINT + route, data=payload, headers={"Content-Type": "application/json"})
    with HTTP.open(request, timeout=timeout) as response:
        return json.load(response)


def read_gpu():
    command = ["nvidia-smi.exe", "-i", "0", "--query-gpu=" + ",".join(GPU_FIELDS), "--format=csv,noheader,nounits"]
    output = subprocess.check_output(command, text=True, timeout=4, creationflags=subprocess.CREATE_NO_WINDOW)
    result = {}
    for label, value in zip(GPU_LABELS, next(csv.reader([output.strip()], skipinitialspace=True)), strict=True):
        try:
            result[label] = float(value)
        except ValueError:
            result[label] = value
    return result


def sample_gpu_during_request(label):
    live = request_json("/metrics").get("live", {})
    gpu = read_gpu()
    still_generating = request_json("/metrics").get("live", {}).get("state") == "generating"
    return {
        "label": label, "time": time.time(), "state": live.get("state"),
        "generated": live.get("generated") if still_generating else None,
        **gpu,
    }


def read_pcie():
    try:
        output = subprocess.check_output(["nvidia-smi.exe", "dmon", "-s", "t", "-c", "1"], text=True,
                                         timeout=3, creationflags=subprocess.CREATE_NO_WINDOW)
        for line in output.splitlines():
            fields = line.split()
            if len(fields) == 3 and fields[0] == "0":
                return {"pcie_rx_mb_s": int(fields[1]), "pcie_tx_mb_s": int(fields[2])}
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return {}


class Sampler:
    def __init__(self):
        psutil.cpu_percent(percpu=True)
        self.previous_disk = psutil.disk_io_counters(perdisk=True)
        self.previous_time = time.monotonic()
        self.previous_cpu_times = {}

    def read_process_cpu(self, elapsed):
        process_core_equivalents = {}
        current_cpu_times = {}
        for process in psutil.process_iter(["name", "cpu_times", "create_time"]):
            process_name = process.info["name"] or "unknown"
            if process.pid in {0, os.getpid()} or process.info["cpu_times"] is None:
                continue
            identity = (process.pid, process.info["create_time"])
            cpu_times = process.info["cpu_times"]
            current_cpu_times[identity] = cpu_times.user + cpu_times.system
            previous_total = self.previous_cpu_times.get(identity)
            if previous_total is not None:
                consumed = max(0, current_cpu_times[identity] - previous_total) / elapsed
                process_core_equivalents[process_name] = process_core_equivalents.get(process_name, 0) + consumed
        self.previous_cpu_times = current_cpu_times
        return process_core_equivalents

    def sample(self, label):
        telemetry = request_json("/metrics")
        live = telemetry.get("live", {})
        system = psutil.virtual_memory()
        per_core = sorted(psutil.cpu_percent(percpu=True), reverse=True)
        disk = psutil.disk_io_counters(perdisk=True)
        now = time.monotonic()
        elapsed = max(now - self.previous_time, 0.001)
        disk_rates = {
            name: round(max(0, values.read_bytes - self.previous_disk[name].read_bytes) / elapsed / 2**20, 2)
            for name, values in disk.items() if name in self.previous_disk
        }
        self.previous_time, self.previous_disk = now, disk

        process_load = self.read_process_cpu(elapsed)

        return {
            "label": label, "time": time.time(), "state": live.get("state"), "phase": live.get("phase"),
            "generated": live.get("generated"), "live_tok_s": live.get("tok_s"),
            "cpu_total_pct": round(statistics.mean(per_core), 1), "cpu_top_core_pct": per_core[0],
            "cpu_top4_pct": round(statistics.mean(per_core[:4]), 1),
            "basalt_cpu_core_equivalents": round(process_load.get("basalt.exe", 0), 2),
            "process_cpu_core_equivalents": {name: round(cores, 2) for name, cores in process_load.items() if cores >= 0.25},
            "available_ram_mib": round(system.available / 2**20), "disk_read_mib_s": disk_rates,
            **read_gpu(), **read_pcie(),
        }


def summarize_decode(samples):
    result = {
        key: round(statistics.median(values), 2)
        for key in (*GPU_LABELS, "pcie_rx_mb_s", "pcie_tx_mb_s", "cpu_total_pct", "cpu_top_core_pct", "cpu_top4_pct",
                    "basalt_cpu_core_equivalents", "available_ram_mib")
        if (values := [sample[key] for sample in samples if isinstance(sample.get(key), (int, float))])
    }
    for flag in ("power_cap", "hw_thermal_slowdown", "sw_thermal_slowdown"):
        result[f"{flag}_samples"] = sum(sample.get(flag) == "Active" for sample in samples)
    disk_names = {name for sample in samples for name in sample.get("disk_read_mib_s", {})}
    result["disk_median_mib_s"] = {
        name: round(statistics.median(sample.get("disk_read_mib_s", {}).get(name, 0) for sample in samples), 2)
        for name in sorted(disk_names)
    }
    process_names = {name for sample in samples for name in sample.get("process_cpu_core_equivalents", {})}
    process_medians = {
        name: round(statistics.median(sample.get("process_cpu_core_equivalents", {}).get(name, 0) for sample in samples), 2)
        for name in process_names
    }
    result["top_process_cpu_cores"] = dict(sorted(process_medians.items(), key=lambda item: (-item[1], item[0]))[:8])
    return result


def ensure_idle(telemetry):
    live = telemetry.get("live", {})
    if live.get("state") not in {"idle", "unloaded", "ready"} or live.get("queued"):
        raise RuntimeError(f"Basalt is serving another request ({live.get('state')}); leaving it alone")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--long-only", action="store_true", help="Only sample the 50K input workload")
    parser.add_argument("--gpu-repeat", type=int, choices=(2, 3), help="Repeat the 50K workload with fast GPU-only sampling")
    arguments = parser.parse_args()
    if request_json("/health").get("service") != "basalt":
        raise RuntimeError("Expected the existing local Basalt service")
    initial = request_json("/metrics")
    ensure_idle(initial)
    output_path = Path(__file__).resolve().parent / f"basalt-utilization-{datetime.now():%Y%m%d-%H%M%S}.json"
    report = {"logical_cpus": os.cpu_count(), "previous_requests": [
        {key: row.get(key) for key in REQUEST_FIELDS} for row in initial.get("requests", [])[:40]
    ], "runs": []}
    print(f"REPORT {output_path}", flush=True)
    sampler = Sampler()
    try:
        report["baseline"] = []
        for _unused in range(6):
            report["baseline"].append(sampler.sample("idle-before-test"))
            time.sleep(0.8)
        report["baseline_median"] = summarize_decode(report["baseline"][1:])
        print(f"BASELINE {json.dumps(report['baseline_median'])}", flush=True)

        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            workloads = [("short", 0), ("about-29k", 1470), ("about-50k", 2520)]
            if arguments.gpu_repeat:
                workloads = [(f"about-50k-{run_number}", 2520) for run_number in range(1, arguments.gpu_repeat + 1)]
            elif arguments.long_only:
                workloads = workloads[-1:]
            for label, line_count in workloads:
                before = request_json("/metrics")
                ensure_idle(before)
                previous_ids = {row["id"] for row in before.get("requests", [])}
                filler = "Archive note: The team catalogued ordinary garden plots, measured rainfall, and noted clear skies.\n"
                prompt = f"{filler * line_count}\nIgnore the archive notes. Write a numbered list of 160 distinct tips for reviewing everyday Python code. Give each tip a complete sentence and a short example. Start directly with the numbered list."
                body = {"model": "qwen4-local", "messages": [{"role": "user", "content": prompt}],
                        "max_tokens": 1152, "temperature": 0, "reasoning_effort": "off", "stream": False}
                samples = []
                record = {"label": label, "samples": samples}
                report["runs"].append(record)
                started = time.monotonic()
                future = pool.submit(request_json, "/v1/chat/completions", body, 180)
                while not future.done():
                    try:
                        sample = sample_gpu_during_request(label) if arguments.gpu_repeat else sampler.sample(label)
                        samples.append(sample)
                    except (OSError, subprocess.SubprocessError) as sample_error:
                        print(f"Sample unavailable: {sample_error}", flush=True)
                    time.sleep(0.35 if arguments.gpu_repeat else 0.65)
                response = future.result()
                end_metrics = request_json("/metrics")
                new_rows = [row for row in end_metrics.get("requests", []) if row["id"] not in previous_ids]
                if len(new_rows) != 1:
                    raise RuntimeError("Another request overlapped the observation; the isolated comparison is invalid")
                record["request"] = {key: new_rows[0].get(key) for key in REQUEST_FIELDS}
                record["api_usage"] = response.get("usage")
                record["elapsed_s"] = round(time.monotonic() - started, 2)
                record["engine"] = {key: end_metrics.get("engine", {}).get(key) for key in (
                    "expert_slots", "expert_total", "expert_cache_mib", "ram_experts_mib", "pool_workers", "spill", "spec", "kv")}
                decode_samples = [sample for sample in samples if (sample.get("generated") or 0) > 5]
                record["decode_samples"] = len(decode_samples)
                record["decode_median"] = summarize_decode(decode_samples)
                for key in ("gpu_c", "gpu_watts"):
                    values = [sample[key] for sample in decode_samples if isinstance(sample.get(key), (int, float))]
                    if values:
                        record[f"decode_peak_{key}"] = max(values)
                print(json.dumps({key: value for key, value in record.items() if key != "samples"}), flush=True)
    finally:
        with output_path.open("x", encoding="utf-8") as report_file:
            json.dump(report, report_file, indent=2)


if __name__ == "__main__":
    main()
