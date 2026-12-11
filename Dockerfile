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

HEALTHCHECK --interval=30s CMD curl -fsS http://127.0.0.1:8080/v1/models > /dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/llama-swap"]
CMD ["--config", "/etc/llama-swap/config.yaml", "--listen", "0.0.0.0:8080"]
