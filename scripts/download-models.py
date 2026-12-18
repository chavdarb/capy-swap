#!/usr/bin/env python3
"""Install the exact model artifacts used by config/llama-swap.yaml."""

import argparse
import errno
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import struct
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
from typing import NamedTuple
from urllib.request import urlopen


MODELS_DIR = Path(__file__).resolve().parents[1] / "models"
VENV_DIR = MODELS_DIR.parent / ".venv"
FLASH_ID = "Qwen3.8-Flash-Next"
FLASH_DIR = "flash-next-64gb-vision"
INKLING_ID = "Inkling-2-Mini"
INKLING_DIR = "inkling2-mini-nvfp4-vision"
GEMMA_ID = "Gemma-4-31B"
ALIGNMENT = 4096
HEADER = struct.Struct("<8sQ16s")
GB = 1_000_000_000


class File(NamedTuple):
    suffix: str
    size: int
    sha256: str


GEMMA_DRAFTER = File(
    "mtp-gemma-4-31B-it.gguf",
    279_955_968,
    "3a5e99fd8d0b23afb1fccd1ee0c9ebd1f571d00399c2dae2292d217feeec0f6b",
)


class Download(NamedTuple):
    directory: str
    repository: str
    revision: str
    stem: str
    files: tuple[File, ...]

    def filename(self, spec):
        return f"{self.stem}{spec.suffix}"


# Revisions and digests from the original Hugging Face downloads and SHA256SUMS.
DOWNLOADS = {
    FLASH_ID: Download(
        "flash-next-64gb-text",
        "Feyd89/Qwen3.8-Flash-Next-GSQ-RCO-capy-flash",
        "3c8ec1b1726799be7c15ccff32a1eec5adcb4efd",
        "qwen3_8_flash_next_gsqrco_mtpB",
        (
            File(".ninfer", 32_000_000_000, "6b59fe5d882aa83c36a7304411f8285c4d8c32227e6cb52c0df2ac67c93f2e54"),
            File(".ninfer.part-0001", 32_000_000_000, "4809db2bf947382a517b9752f13ae770f5b7c61c2fac698a66e4cd077c763109"),
            File(".ninfer.part-0002", 32_000_000_000, "3f9a3cf0b5f91f63c8f777cd7c55f17a3906cfaa6642fe5e0394d5582a12bf4a"),
            File(".ninfer.part-0003", 12_905_129_712, "68a198d635906c4e9086bd060f840e7ab4d2a8a67fa6e6d7ac608770534e8c39"),
            File(".draft_shortlist.txt", 709_448, "b4246571cdad2619dee44f715159d7eebdcaa7f3f34f02afd9f73005a7c427ec"),
        ),
    ),
    "Qwen3.8-27B": Download(
        "27b",
        "Feyd89/Qwen3.8-27B-QUASAR-QAT-nvfp4-NInfer",
        "b86a2c38cec26305cd09aa04326b523ccf5b4c6e",
        "qwen3_8_27b_quasar_nvfp4",
        (File(".ninfer", 17_397_699_076, "808a0fa3bb5b3256aadef0d5c8264c106122d1e8483bd2cf74db4e1183cbb570"),),
    ),
    "Qwen4-35B-A3B": Download(
        "qwen4-35b",
        "Feyd89/Qwen4-35B-A3B-NVFP4-capy-flash",
        "69687cf5a3dc2d9e3b349a9353c510041c348b21",
        "qwen4_35b_a3b_nvfp4_a16_vision",
        (
            File(".ninfer", 32_000_000_000, "80773059e4dc051336fe4d976dbc737bb2b217248ebcb5adad5d52b75ea98238"),
            File(".ninfer.part-0001", 10_810_509_056, "54cd8c6c2fea2d6a4adf9ef3fb029951345efa6a702f9831b110dcfd629b6a16"),
            File(".draft_shortlist.txt", 709_474, "1e48efcca25a836e46975842cac156ba1da6e5cb63d137c9d616049790385d26"),
        ),
    ),
    INKLING_ID: Download(
        "inkling2-mini",
        "Feyd89/Inkling-2-Mini-NVFP4-capy-flash",
        "2765022608a88f86251fd70e144a9627be017b21",
        "capy-flash-inkling2-mini-nvfp4",
        (File(".ninfer", 20_329_426_176, "db6bcdb57f503130fcf37cd3a18f11c8942ce876ae9a8b451db3a78bbb2404ab"),),
    ),
    GEMMA_ID: Download(
        "gemma-4-31b",
        "unsloth/gemma-4-31B-it-qat-GGUF",
        "43cc1aeb31adf47ec06a854507ce552cd9862e6f",
        "",
        (
            File("gemma-4-31B-it-qat-UD-Q4_K_XL.gguf", 17_287_670_048, "00b5a7c497f0c8934033088c10a7fa9a4c015e46ee6d89e9c6890650ba5d0e71"),
            File("mmproj-F16.gguf", 1_198_957_024, "4775e1bf6ef6f8df94caed2d672c74432f0722565e5225a170c72949ebe4cf23"),
            GEMMA_DRAFTER,
        ),
    ),
}

# Capy-Flash v0.17.4 and the donor revision recorded in the existing vision build.
CAPY_COMMIT = "085bfe3c05814e11c07aadac37d5bd6065bbdef2"
CAPY_ARCHIVE_SHA256 = "218fb1e2c86083404786dabbb958431316200ec970fe512454b7b5e10cb4a2ea"
VISION_URL = (
    "https://huggingface.co/Feyd89/Qwen3.8-Flash-Next-NVFP4-Vision-capy-flash/resolve/"
    "0302f87af5a4f19830f314387d72bcf0bb55eab3/qwen3_8_flash_next_nvfp4_idxgdnq8.ninfer"
)

# The builder generates a fresh artifact UUID. Verify the logical payload and
# normalized metadata so an equivalent build can be checked offline.
FLASH_METADATA_SHA256 = "f50fa3f99bc3183c686fb1e92eca5841469e2bd8cd3395955c80aadfa6caade6"
FLASH_PAYLOAD_SHA256 = "687ac738177acf754c091678eea5c3039133e54cfb26e4cfe000288397959d9e"
FLASH_BUILD_SPACE = 111 * GB

# Inkling's vision builder first shipped in v0.17.9. Pin its source separately
# from Flash-Next so existing Flash-Next installations keep verifying offline.
INKLING_CAPY_COMMIT = "b515dc09c9c003431348a486c9b1b3b3bf52f7f2"
INKLING_CAPY_ARCHIVE_SHA256 = "e7b01f5bbe56847c808deabc9c217179dddcb2186d52f4dc7553d756d023ae65"
INKLING_METADATA_SHA256 = "535581318c752b2a6315504e59defbf33c9ed0d2b60e9b3715b7fb04337ce9ac"
INKLING_PAYLOAD_SHA256 = "b5e661702f2de0054a79be5301125a3f9e3b540fb3b903c37fb9948d27d2e0f3"
INKLING_BUILD_SPACE = 23 * GB


def hash_stream(stream, digest):
    while chunk := stream.read(8 * 1024 * 1024):
        digest.update(chunk)


def verify_file(path, spec):
    if path.stat().st_size != spec.size:
        raise ValueError(f"{path}: expected {spec.size:,} bytes")
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        hash_stream(stream, digest)
    if digest.hexdigest() != spec.sha256:
        raise ValueError(f"{path}: SHA-256 mismatch")


def verify_flash(directory):
    source = DOWNLOADS[FLASH_ID]
    stem = f"{source.stem}_vision"
    entry = directory / f"{stem}.ninfer"
    with entry.open("rb") as stream:
        magic, length, artifact_id = HEADER.unpack(stream.read(HEADER.size))
        if magic != b"NINFER\0\3" or not 0 < length <= 64 * 1024 * 1024:
            raise ValueError(f"{entry}: invalid NInfer v3 header")
        metadata = json.loads(stream.read(length))

    segments = metadata.pop("files")
    names = [f"{entry.name}.part-{index:04d}" for index in range(1, 4)]
    if [segment["path"] for segment in segments] != [None, *names]:
        raise ValueError(f"{entry}: expected three matching shards")

    # Older builds used /resolve/main in the donor URL. The pinned source
    # revision and artifact ID are still covered by the metadata hash.
    metadata["provenance"]["vision"].pop("source")
    normalized = json.dumps(metadata, sort_keys=True, separators=(",", ":")).encode()
    if hashlib.sha256(normalized).hexdigest() != FLASH_METADATA_SHA256:
        raise ValueError(f"{entry}: Flash-Next vision metadata mismatch")

    verify_file(directory / f"{stem}.draft_shortlist.txt", source.files[-1])
    entry_offset = (HEADER.size + length + ALIGNMENT - 1) // ALIGNMENT * ALIGNMENT
    digest = hashlib.sha256()
    for index, (segment, path) in enumerate(zip(segments, [entry, *(directory / name for name in names)])):
        offset = ALIGNMENT if index else entry_offset
        if path.stat().st_size != offset + segment["payload_bytes"]:
            raise ValueError(f"{path}: size does not match the NInfer directory")
        with path.open("rb") as stream:
            if index and HEADER.unpack(stream.read(HEADER.size)) != (b"NINPRT\0\3", index, artifact_id):
                raise ValueError(f"{path}: shard header does not match {entry.name}")
            stream.seek(offset)
            hash_stream(stream, digest)
    if digest.hexdigest() != FLASH_PAYLOAD_SHA256:
        raise ValueError(f"{entry}: Flash-Next vision payload SHA-256 mismatch")


def verify_inkling(directory):
    source = DOWNLOADS[INKLING_ID]
    entry = directory / f"{source.stem}_vision.ninfer"
    with entry.open("rb") as stream:
        magic, length, _ = HEADER.unpack(stream.read(HEADER.size))
        if magic != b"NINFER\0\3" or not 0 < length <= 64 * 1024 * 1024:
            raise ValueError(f"{entry}: invalid NInfer v3 header")
        metadata = json.loads(stream.read(length))
        segment, = metadata["files"]
        offset = (HEADER.size + length + ALIGNMENT - 1) // ALIGNMENT * ALIGNMENT
        if segment["path"] is not None or entry.stat().st_size != offset + segment["payload_bytes"]:
            raise ValueError(f"{entry}: expected a single complete NInfer file")

        # The writer generates a new UUID on each build; the JSON directory
        # and logical payload are independent of that identifier.
        normalized = json.dumps(metadata, sort_keys=True, separators=(",", ":")).encode()
        if hashlib.sha256(normalized).hexdigest() != INKLING_METADATA_SHA256:
            raise ValueError(f"{entry}: Inkling vision metadata mismatch")
        digest = hashlib.sha256()
        stream.seek(offset)
        hash_stream(stream, digest)
        if digest.hexdigest() != INKLING_PAYLOAD_SHA256:
            raise ValueError(f"{entry}: Inkling vision payload SHA-256 mismatch")


def require_space(directory, needed):
    free = shutil.disk_usage(directory).free
    if free < needed:
        raise ValueError(f"{directory}: need {needed / GB:.1f} GB free, have {free / GB:.1f} GB")


def venv_python():
    python = VENV_DIR / "bin" / "python"
    if not python.is_file() or subprocess.run(
        [python, "-I", "-c", "import pip"], stderr=subprocess.DEVNULL,
    ).returncode:
        print(f"Preparing Python environment in {VENV_DIR}", flush=True)
        if subprocess.run([sys.executable, "-m", "venv", str(VENV_DIR)]).returncode:
            raise ValueError(f"could not set up {VENV_DIR}; on Ubuntu, install python3-venv and retry")
    return python


def download(source, directory, extra_space=0):
    directory.mkdir(exist_ok=True)
    cache = directory / ".cache" / "huggingface" / "download"
    missing = []
    remaining = 0
    for spec in source.files:
        path = directory / source.filename(spec)
        try:
            verify_file(path, spec)
        except FileNotFoundError:
            pass
        except ValueError as error:
            print(f"{error}; retrying staged download", flush=True)
            path.unlink()
        else:
            continue
        missing.append(spec)
        # Large Hugging Face files use their SHA-256 as the ETag. Match the
        # ETag rather than the filename, which differs across hf versions.
        partials = cache.glob(f"*.{spec.sha256}.incomplete")
        allocated = max((partial.stat().st_blocks * 512 for partial in partials), default=0)
        remaining += spec.size - min(spec.size, allocated)

    require_space(directory, remaining + extra_space)
    if missing:
        python = venv_python()
        hf = python.with_name("hf")
        if not os.access(hf, os.X_OK):
            subprocess.run([python, "-I", "-m", "pip", "install", "huggingface-hub>=0.34"], check=True)
        filenames = [source.filename(spec) for spec in missing]
        subprocess.run(
            [hf, "download", source.repository, *filenames, "--revision", source.revision,
             "--local-dir", str(directory)],
            check=True,
        )
        for spec in missing:
            verify_file(directory / source.filename(spec), spec)


def fetch_builder(directory, commit, archive_sha256, packages):
    archive = directory / "capy-flash.tar.gz"
    url = f"https://codeload.github.com/ValerioDolci/capy-flash/tar.gz/{commit}"
    with urlopen(url, timeout=60) as response, archive.open("wb") as stream:
        shutil.copyfileobj(response, stream)
    digest = hashlib.sha256()
    with archive.open("rb") as stream:
        hash_stream(stream, digest)
    if digest.hexdigest() != archive_sha256:
        raise ValueError(f"{url}: Capy-Flash source archive SHA-256 mismatch")

    # Extract only the builder and its Python dependencies.
    prefix = f"capy-flash-{commit}/"
    script = "tools/capy_flash/add_vision.py"
    with tarfile.open(archive, "r:gz") as bundle:
        for member in bundle.getmembers():
            name = member.name.removeprefix(prefix)
            if member.isfile() and name.endswith(".py") and (
                name in (script, "tools/__init__.py") or name.startswith(packages)
            ):
                target = directory / name
                target.parent.mkdir(parents=True, exist_ok=True)
                with bundle.extractfile(member) as source, target.open("wb") as stream:
                    shutil.copyfileobj(source, stream)
    return directory / script


def install_flash(source, staging, destination):
    text = staging / source.directory
    work = staging / "flash-next-build"
    if work.exists():
        shutil.rmtree(work)
    download(source, text, extra_space=FLASH_BUILD_SPACE)
    with TemporaryDirectory(dir=staging) as tools:
        builder = fetch_builder(Path(tools), CAPY_COMMIT, CAPY_ARCHIVE_SHA256, ("tools/artifact/",))
        output = work / destination.name
        try:
            subprocess.run(
                [sys.executable, str(builder), "--text", str(text / f"{source.stem}.ninfer"),
                 "--vision", VISION_URL, "--out", str(output)],
                check=True,
            )
            verify_flash(output)
            output.rename(destination)
        finally:
            if work.exists():
                shutil.rmtree(work)
    shutil.rmtree(text)


def install_inkling(source, staging, destination):
    installed = MODELS_DIR / source.directory
    spec, = source.files
    entry = installed / source.filename(spec)
    if entry.exists() or entry.is_symlink():
        verify_file(entry, spec)
        require_space(staging, INKLING_BUILD_SPACE)
    else:
        text = staging / source.directory
        download(source, text, extra_space=INKLING_BUILD_SPACE)
        entry = text / source.filename(spec)

    python = venv_python()
    if subprocess.run(
        [python, "-I", "-c", "import numpy, torch"], stderr=subprocess.DEVNULL,
    ).returncode:
        subprocess.run(
            [python, "-I", "-m", "pip", "install", "torch", "--index-url", "https://download.pytorch.org/whl/cpu"],
            check=True,
        )
        subprocess.run([python, "-I", "-m", "pip", "install", "numpy"], check=True)

    with TemporaryDirectory(dir=staging, prefix="inkling-vision-") as work:
        work = Path(work)
        builder = fetch_builder(
            work, INKLING_CAPY_COMMIT, INKLING_CAPY_ARCHIVE_SHA256,
            ("tools/artifact/", "tools/capy_flash/", "tools/convert/"),
        )
        output = work / destination.name
        subprocess.run(
            [python, str(builder), "--text", str(entry), "--out", str(output)],
            check=True,
        )
        verify_inkling(output)
        output.rename(destination)
    if entry.parent != installed:
        shutil.rmtree(entry.parent)


def remove_inkling_text(source):
    directory = MODELS_DIR / source.directory
    spec, = source.files
    entry = directory / source.filename(spec)
    if directory.is_symlink() or entry.is_symlink() or not entry.is_file():
        return
    try:
        verify_file(entry, spec)
    except ValueError as error:
        print(f"{error}; keeping the existing Inkling text file", file=sys.stderr)
        return
    entry.unlink()
    try:
        directory.rmdir()
    except OSError as error:
        if error.errno != errno.ENOTEMPTY:
            raise
    print(f"{entry}: removed unused Inkling text artifact", flush=True)


def install_download(source, staging, destination, upgrade_file=None):
    directory = staging / source.directory
    if upgrade_file is not None:
        source = source._replace(files=(upgrade_file,))
    download(source, directory)
    cache = directory / ".cache" / "huggingface"
    if cache.exists():
        shutil.rmtree(cache)
        cache.parent.rmdir()
    if upgrade_file is None:
        directory.rename(destination)
    else:
        name = source.filename(upgrade_file)
        # Publish only the missing file, without replacing an installed artifact.
        path = directory / name
        os.link(path, destination / name)
        path.unlink()


def prepare(model, verify_only, staging=None):
    source = DOWNLOADS[model]
    destination = MODELS_DIR / {FLASH_ID: FLASH_DIR, INKLING_ID: INKLING_DIR}.get(model, source.directory)
    print(f"{model}: {destination}", flush=True)
    if destination.exists() or destination.is_symlink() or verify_only:
        if model == FLASH_ID:
            verify_flash(destination)
        elif model == INKLING_ID:
            verify_inkling(destination)
            if not verify_only:
                remove_inkling_text(source)
        else:
            for spec in source.files:
                path = destination / source.filename(spec)
                try:
                    verify_file(path, spec)
                except FileNotFoundError:
                    # Existing Gemma installs only need the newly added drafter.
                    if verify_only or model != GEMMA_ID or spec != GEMMA_DRAFTER or path.is_symlink():
                        raise
                    install_download(source, staging, destination, upgrade_file=spec)
        print(f"{model}: verified", flush=True)
        return

    if model == FLASH_ID:
        install_flash(source, staging, destination)
    elif model == INKLING_ID:
        install_inkling(source, staging, destination)
        remove_inkling_text(source)
    else:
        install_download(source, staging, destination)
    print(f"{model}: installed and verified", flush=True)


def stop(signum, frame):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(prog="download-models.sh", description=__doc__)
    parser.add_argument("--verify", action="store_true", help="check installed artifacts offline")
    parser.add_argument("model", nargs="?", choices=DOWNLOADS, help="prepare one model (default: all)")
    args = parser.parse_args()
    models = [args.model] if args.model else DOWNLOADS
    signal.signal(signal.SIGTERM, stop)
    try:
        if args.verify:
            for model in models:
                prepare(model, verify_only=True)
        else:
            staging = MODELS_DIR / ".download"
            staging.mkdir(parents=True, exist_ok=True)
            with (staging / "lock").open("a") as lock:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    raise ValueError("another model download is running") from None
                for model in models:
                    prepare(model, verify_only=False, staging=staging)
    except KeyboardInterrupt:
        parser.exit(130, "\ndownload-models: interrupted\n")
    except (OSError, ValueError, KeyError, TypeError, struct.error, subprocess.CalledProcessError) as error:
        parser.exit(1, f"download-models: {error}\n")


if __name__ == "__main__":
    main()
