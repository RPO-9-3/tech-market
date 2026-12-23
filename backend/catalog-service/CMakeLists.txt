cmake_minimum_required(VERSION 3.16)

project(techmarket_catalog LANGUAGES CXX)

add_executable(catalog-service src/main.cpp)
target_compile_features(catalog-service PRIVATE cxx_std_17)

if(WIN32)
    target_link_libraries(catalog-service PRIVATE ws2_32)
endif()

if(MSVC)
    target_compile_options(catalog-service PRIVATE /utf-8)
endif()
