package com.festas.ai.bridge;

import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

final class RedisRespClient {
    private static final int MAX_RESPONSE_BYTES = 2_097_152;
    private final BridgeConfig config;

    RedisRespClient(BridgeConfig config) {
        this.config = config;
    }

    Object command(String... arguments) throws IOException {
        Socket socket;
        if (config.redisTls()) {
            SSLSocket tlsSocket = (SSLSocket) SSLSocketFactory.getDefault().createSocket();
            SSLParameters parameters = tlsSocket.getSSLParameters();
            parameters.setEndpointIdentificationAlgorithm("HTTPS");
            tlsSocket.setSSLParameters(parameters);
            socket = tlsSocket;
        } else {
            socket = new Socket();
        }
        try (socket) {
            socket.connect(new InetSocketAddress(config.redisHost(), config.redisPort()), 2_000);
            if (socket instanceof SSLSocket tlsSocket) tlsSocket.startHandshake();
            socket.setSoTimeout(2_000);
            InputStream input = new BoundedInputStream(new BufferedInputStream(socket.getInputStream()));
            BufferedOutputStream output = new BufferedOutputStream(socket.getOutputStream());
            if (!config.redisPassword().isEmpty()) {
                if (config.redisUsername().isEmpty()) writeCommand(output, "AUTH", config.redisPassword());
                else writeCommand(output, "AUTH", config.redisUsername(), config.redisPassword());
                readResponse(input);
            }
            if (config.redisDatabase() != 0) {
                writeCommand(output, "SELECT", Integer.toString(config.redisDatabase()));
                readResponse(input);
            }
            writeCommand(output, arguments);
            return readResponse(input);
        }
    }

    private static void writeCommand(BufferedOutputStream output, String... arguments) throws IOException {
        output.write(("*" + arguments.length + "\r\n").getBytes(StandardCharsets.US_ASCII));
        for (String argument : arguments) {
            byte[] bytes = argument.getBytes(StandardCharsets.UTF_8);
            output.write(("$" + bytes.length + "\r\n").getBytes(StandardCharsets.US_ASCII));
            output.write(bytes);
            output.write('\r');
            output.write('\n');
        }
        output.flush();
    }

    private static Object readResponse(InputStream input) throws IOException {
        int marker = input.read();
        if (marker == -1) throw new IOException("Redis closed the connection");
        return switch (marker) {
            case '+' -> readLine(input);
            case '-' -> throw new RedisCommandException(readLine(input));
            case ':' -> Long.parseLong(readLine(input));
            case '$' -> readBulk(input);
            case '*' -> readArray(input);
            default -> throw new IOException("Unsupported Redis response");
        };
    }

    private static Object readBulk(InputStream input) throws IOException {
        int length = Integer.parseInt(readLine(input));
        if (length == -1) return null;
        if (length < 0 || length > MAX_RESPONSE_BYTES) throw new IOException("Redis reply exceeds the byte limit");
        byte[] bytes = input.readNBytes(length);
        if (bytes.length != length || input.read() != '\r' || input.read() != '\n') {
            throw new IOException("Truncated Redis response");
        }
        return new String(bytes, StandardCharsets.UTF_8);
    }

    private static List<Object> readArray(InputStream input) throws IOException {
        int count = Integer.parseInt(readLine(input));
        if (count == -1) return null;
        if (count < 0 || count > 131_072) throw new IOException("Redis array exceeds the item limit");
        List<Object> values = new ArrayList<>(count);
        for (int index = 0; index < count; index += 1) values.add(readResponse(input));
        return values;
    }

    private static String readLine(InputStream input) throws IOException {
        StringBuilder value = new StringBuilder();
        int previous = -1;
        while (value.length() <= MAX_RESPONSE_BYTES) {
            int current = input.read();
            if (current == -1) throw new IOException("Truncated Redis response");
            if (previous == '\r' && current == '\n') {
                value.setLength(value.length() - 1);
                return value.toString();
            }
            value.append((char) current);
            previous = current;
        }
        throw new IOException("Redis line exceeds the byte limit");
    }

    static final class RedisCommandException extends IOException {
        RedisCommandException(String message) {
            super(message);
        }

        private static final class BoundedInputStream extends FilterInputStream {
            private int bytesRead;

            BoundedInputStream(InputStream input) {
                super(input);
            }

            @Override
            public int read() throws IOException {
                int value = super.read();
                if (value != -1) addBytes(1);
                return value;
            }

            @Override
            public int read(byte[] buffer, int offset, int length) throws IOException {
                int count = super.read(buffer, offset, length);
                if (count > 0) addBytes(count);
                return count;
            }

            private void addBytes(int count) throws IOException {
                bytesRead += count;
                if (bytesRead > MAX_RESPONSE_BYTES) throw new IOException("Redis response exceeds the byte limit");
            }
        }
    }
}
