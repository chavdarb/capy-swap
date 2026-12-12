ARG CAPY_FLASH_IMAGE=capy-flash:unconfigured
FROM ${CAPY_FLASH_IMAGE}

ARG LLAMA_SWAP_VERSION
RUN set -eu; \
    cd /tmp; \
    version="${LLAMA_SWAP_VERSION#v}"; \
    base="https://github.com/mostlygeek/llama-swap/releases/download/${LLAMA_SWAP_VERSION}"; \
    asset="llama-swap_${version}_linux_amd64.tar.gz"; \
    curl -fsSLo "$asset" "$base/$asset"; \
    curl -fsSLo checksums.txt "$base/llama-swap_${version}_checksums.txt"; \
    awk -v asset="$asset" '$2 == asset { print }' checksums.txt | sha256sum -c -; \
    tar -xzf "$asset" -C /usr/local/bin llama-swap; \
    rm "$asset" checksums.txt

ARG LLAMA_CPP_BUILD
ARG LLAMA_CPP_CUDA_VERSION
ARG LLAMA_CPP_BIN_SHA256
ARG LLAMA_CPP_CUDA_SHA256
RUN set -eu; \
    cd /tmp; \
    base="https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_CPP_BUILD}"; \
    binary="llama-${LLAMA_CPP_BUILD}-bin-ubuntu-cuda-${LLAMA_CPP_CUDA_VERSION}-x64.tar.gz"; \
    runtime="cudart-${binary}"; \
    curl -fsSLo "$binary" "$base/$binary"; \
    curl -fsSLo "$runtime" "$base/$runtime"; \
    printf '%s  %s\n' "$LLAMA_CPP_BIN_SHA256" "$binary" "$LLAMA_CPP_CUDA_SHA256" "$runtime" | sha256sum -c -; \
    mkdir -p /opt/llama.cpp; \
    tar -xzf "$binary" -C /opt/llama.cpp --strip-components=1; \
    tar -xzf "$runtime" -C /opt/llama.cpp --strip-components=1; \
    rm "$binary" "$runtime"; \
    LD_LIBRARY_PATH=/opt/llama.cpp /opt/llama.cpp/llama-server --version

HEALTHCHECK --interval=30s CMD curl -fsS http://127.0.0.1:8080/v1/models > /dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/llama-swap"]
CMD ["--config", "/etc/llama-swap/config.yaml", "--listen", "0.0.0.0:8080"]
