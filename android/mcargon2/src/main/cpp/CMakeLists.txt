cmake_minimum_required(VERSION 3.22.1)
project(mcargon2 C)

# The Argon2 reference implementation, the copy the iOS app vendors (see
# argon2/UPSTREAM.md: empty salts allowed, for phrase keys), without threads.
add_library(mcargon2 SHARED
        argon2_jni.c
        argon2/argon2.c
        argon2/core.c
        argon2/ref.c
        argon2/encoding.c
        argon2/blake2/blake2b.c)
target_include_directories(mcargon2 PRIVATE argon2 argon2/include argon2/blake2)
# One lane is all the app asks for.
target_compile_definitions(mcargon2 PRIVATE ARGON2_NO_THREADS)
# Optimise debug builds too: unoptimised, a 64 MiB run takes seconds.
target_compile_options(mcargon2 PRIVATE -O3 -Wall)
