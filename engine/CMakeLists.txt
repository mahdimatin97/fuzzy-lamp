cmake_minimum_required(VERSION 3.20)
project(hybrid_dj_engine CXX)

# Native build of the HYBRID DJ PRO engine core: used for the offline acceptance tests and
# the hdj-render tool. The browser build compiles the same sources to WebAssembly via
# scripts/build-wasm.sh; a future JUCE host links hdj_core directly.

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

add_library(hdj_core STATIC
  src/Track.cpp
  src/Voices.cpp
  src/Deck.cpp
  src/Mixer.cpp
  src/Filters.cpp
  src/Automation.cpp
  src/Echo.cpp
  src/Fx.cpp
  src/Engine.cpp
  src/CApi.cpp)
target_include_directories(hdj_core PUBLIC include third_party)
target_compile_options(hdj_core PRIVATE -Wall -Wextra -O2)

enable_testing()
add_executable(hdj_tests tests/test_engine.cpp)
target_link_libraries(hdj_tests PRIVATE hdj_core)
add_test(NAME engine COMMAND hdj_tests ${CMAKE_BINARY_DIR}/test-output)

add_executable(hdj_render tools/hdj_render.cpp)
target_link_libraries(hdj_render PRIVATE hdj_core)
