#include <algorithm>
#include <cstdlib>
#include <iostream>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
using SocketHandle = SOCKET;
constexpr SocketHandle invalidSocket = INVALID_SOCKET;
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>
using SocketHandle = int;
constexpr SocketHandle invalidSocket = -1;
#endif

struct Product
{
    int id;
    std::string name;
    std::string category;
    std::string description;
    int price;
    int stock;
    std::string label;
    std::string image;
    std::string accent;
};

const std::vector<Product>& products()
{
    static const std::vector<Product> items{
        {1, "AMD Ryzen 5 5600", "Процессоры", "6 ядер, 12 потоков и высокая производительность для игр и работы.", 10899, 12, "R5", "amd-ryzen-5600.jpg", "#b56c50"},
        {2, "Intel Core i5-12400F", "Процессоры", "6 производительных ядер для современной домашней сборки.", 11999, 8, "i5", "intel-core-i5-12400f.jpg", "#557d98"},
        {3, "GeForce RTX 4060 8 ГБ", "Видеокарты", "Компактная видеокарта для игр в Full HD и работы с графикой.", 35999, 5, "4060", "geforce-rtx-4060.png", "#6d876c"},
        {4, "Radeon RX 7600 8 ГБ", "Видеокарты", "Быстрая видеокарта с поддержкой современных игровых технологий.", 39999, 4, "RX", "radeon-rx-7600.webp", "#b45e4c"},
        {5, "Kingston Fury Beast 16 ГБ DDR4-3200", "Память", "Один модуль DDR4-3200 для расширения памяти компьютера.", 18794, 20, "16 GB", "kingston-fury-beast-16gb.jpg", "#827191"},
        {6, "Kingston NV2 1 ТБ", "Накопители", "Быстрый NVMe SSD для системы, приложений и игр.", 6453, 15, "1 TB", "kingston-nv2-1tb.jpg", "#537a8b"},
        {7, "DeepCool PK650D 650 Вт", "Корпуса и питание", "Блок питания формата ATX мощностью 650 Вт с сертификатом 80 PLUS Bronze.", 5357, 9, "650 W", "deepcool-pk650d.jpg", "#aa8756"},
        {8, "DeepCool CC560", "Корпуса и питание", "Просторный корпус с четырьмя 120-мм вентиляторами.", 5499, 7, "CC560", "deepcool-cc560.webp", "#637a70"}
    };
    return items;
}

std::string escapeJson(const std::string& value)
{
    std::string escaped;
    escaped.reserve(value.size());
    for (unsigned char character : value)
    {
        switch (character)
        {
            case '"': escaped += "\\\""; break;
            case '\\': escaped += "\\\\"; break;
            case '\b': escaped += "\\b"; break;
            case '\f': escaped += "\\f"; break;
            case '\n': escaped += "\\n"; break;
            case '\r': escaped += "\\r"; break;
            case '\t': escaped += "\\t"; break;
            default:
                if (character < 0x20)
                {
                    const char digits[] = "0123456789abcdef";
                    escaped += "\\u00";
                    escaped += digits[(character >> 4) & 0x0f];
                    escaped += digits[character & 0x0f];
                }
                else
                {
                    escaped += static_cast<char>(character);
                }
        }
    }
    return escaped;
}

std::string serializeProduct(const Product& product)
{
    return "{\"id\":" + std::to_string(product.id)
        + ",\"name\":\"" + escapeJson(product.name)
        + "\",\"category\":\"" + escapeJson(product.category)
        + "\",\"description\":\"" + escapeJson(product.description)
        + "\",\"price\":" + std::to_string(product.price)
        + ",\"stock\":" + std::to_string(product.stock)
        + ",\"label\":\"" + escapeJson(product.label)
        + "\",\"image\":\"" + escapeJson(product.image)
        + "\",\"accent\":\"" + escapeJson(product.accent) + "\"}";
}

std::string serializeProducts()
{
    std::string result = "[";
    for (std::size_t index = 0; index < products().size(); ++index)
    {
        if (index > 0)
        {
            result += ",";
        }
        result += serializeProduct(products()[index]);
    }
    result += "]";
    return result;
}

std::string serializeCategories()
{
    std::set<std::string> categories;
    for (const Product& product : products())
    {
        categories.insert(product.category);
    }

    std::string result = "[";
    bool first = true;
    for (const std::string& category : categories)
    {
        if (!first)
        {
            result += ",";
        }
        result += "\"" + escapeJson(category) + "\"";
        first = false;
    }
    result += "]";
    return result;
}

void closeSocket(SocketHandle socket)
{
#ifdef _WIN32
    closesocket(socket);
#else
    close(socket);
#endif
}

bool sendAll(SocketHandle socket, const std::string& response)
{
    std::size_t sent = 0;
    while (sent < response.size())
    {
        const int remaining = static_cast<int>(response.size() - sent);
#ifdef _WIN32
        const int count = send(socket, response.data() + sent, remaining, 0);
#else
        const ssize_t count = send(socket, response.data() + sent, static_cast<std::size_t>(remaining), MSG_NOSIGNAL);
#endif
        if (count <= 0)
        {
            return false;
        }
        sent += static_cast<std::size_t>(count);
    }
    return true;
}

std::string statusText(int status)
{
    switch (status)
    {
        case 200: return "200 OK";
        case 204: return "204 No Content";
        case 400: return "400 Bad Request";
        case 404: return "404 Not Found";
        case 405: return "405 Method Not Allowed";
        case 409: return "409 Conflict";
        default: return "500 Internal Server Error";
    }
}

void respond(SocketHandle client, int status, const std::string& body)
{
    std::ostringstream response;
    response << "HTTP/1.1 " << statusText(status) << "\r\n"
             << "Content-Type: application/json; charset=utf-8\r\n"
             << "Access-Control-Allow-Origin: *\r\n"
             << "Access-Control-Allow-Methods: GET, OPTIONS\r\n"
             << "Access-Control-Allow-Headers: Content-Type\r\n"
             << "Cache-Control: no-store\r\n"
             << "Content-Length: " << body.size() << "\r\n"
             << "Connection: close\r\n\r\n"
             << body;
    sendAll(client, response.str());
}

void handleClient(SocketHandle client)
{
    std::string request;
    char buffer[4096];
    while (request.find("\r\n\r\n") == std::string::npos && request.size() < 16384)
    {
#ifdef _WIN32
        const int count = recv(client, buffer, static_cast<int>(sizeof(buffer)), 0);
#else
        const ssize_t count = recv(client, buffer, sizeof(buffer), 0);
#endif
        if (count <= 0)
        {
            return;
        }
        request.append(buffer, static_cast<std::size_t>(count));
    }

    const std::size_t lineEnd = request.find("\r\n");
    std::istringstream requestLine(request.substr(0, lineEnd));
    std::string method;
    std::string path;
    std::string version;
    requestLine >> method >> path >> version;

    if (method == "OPTIONS")
    {
        respond(client, 204, "");
        return;
    }
    if (method != "GET")
    {
        respond(client, 405, "{\"error\":\"Метод не поддерживается\",\"code\":\"METHOD_NOT_ALLOWED\"}");
        return;
    }

    const std::size_t queryStart = path.find('?');
    if (queryStart != std::string::npos)
    {
        path.resize(queryStart);
    }

    if (path == "/health")
    {
        respond(client, 200, "{\"service\":\"catalog-service\",\"status\":\"ok\"}");
        return;
    }
    if (path == "/api/products")
    {
        respond(client, 200, serializeProducts());
        return;
    }
    if (path == "/api/categories")
    {
        respond(client, 200, serializeCategories());
        return;
    }
    if (path.rfind("/api/products/", 0) == 0)
    {
        const std::string idText = path.substr(std::string("/api/products/").size());
        try
        {
            std::size_t parsedCharacters = 0;
            const int id = std::stoi(idText, &parsedCharacters);
            if (parsedCharacters != idText.size())
            {
                respond(client, 400, "{\"error\":\"Некорректный идентификатор товара\",\"code\":\"INVALID_PRODUCT_ID\"}");
                return;
            }
            const auto found = std::find_if(products().begin(), products().end(), [id](const Product& product)
            {
                return product.id == id;
            });
            if (found == products().end())
            {
                respond(client, 404, "{\"error\":\"Товар не найден\",\"code\":\"PRODUCT_NOT_FOUND\"}");
                return;
            }
            respond(client, 200, serializeProduct(*found));
            return;
        }
        catch (const std::exception&)
        {
            respond(client, 400, "{\"error\":\"Некорректный идентификатор товара\",\"code\":\"INVALID_PRODUCT_ID\"}");
            return;
        }
    }

    respond(client, 404, "{\"error\":\"Маршрут не найден\",\"code\":\"NOT_FOUND\"}");
}

int main()
{
#ifdef _WIN32
    WSADATA socketData{};
    if (WSAStartup(MAKEWORD(2, 2), &socketData) != 0)
    {
        std::cerr << "Не удалось запустить сетевую библиотеку Windows." << std::endl;
        return 1;
    }
#endif

    int port = 8081;
    if (const char* configuredPort = std::getenv("CATALOG_PORT"))
    {
        try
        {
            port = std::stoi(configuredPort);
        }
        catch (const std::exception&)
        {
            std::cerr << "CATALOG_PORT должен быть числом." << std::endl;
            return 1;
        }
    }

    const SocketHandle server = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (server == invalidSocket)
    {
        std::cerr << "Не удалось создать серверный сокет." << std::endl;
        return 1;
    }

    int reuseAddress = 1;
#ifdef _WIN32
    setsockopt(server, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&reuseAddress), sizeof(reuseAddress));
#else
    setsockopt(server, SOL_SOCKET, SO_REUSEADDR, &reuseAddress, sizeof(reuseAddress));
#endif

    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_port = htons(static_cast<unsigned short>(port));
    address.sin_addr.s_addr = htonl(INADDR_ANY);

    if (bind(server, reinterpret_cast<sockaddr*>(&address), sizeof(address)) != 0)
    {
        std::cerr << "Не удалось занять порт " << port << ". Проверьте, не запущен ли другой сервис." << std::endl;
        closeSocket(server);
        return 1;
    }
    if (listen(server, 16) != 0)
    {
        std::cerr << "Не удалось запустить прослушивание порта." << std::endl;
        closeSocket(server);
        return 1;
    }

    std::cout << "Сервис каталога запущен: http://localhost:" << port << std::endl;
    while (true)
    {
        sockaddr_in clientAddress{};
#ifdef _WIN32
        int addressLength = sizeof(clientAddress);
#else
        socklen_t addressLength = sizeof(clientAddress);
#endif
        const SocketHandle client = accept(server, reinterpret_cast<sockaddr*>(&clientAddress), &addressLength);
        if (client == invalidSocket)
        {
            continue;
        }
        handleClient(client);
        closeSocket(client);
    }

#ifdef _WIN32
    WSACleanup();
#endif
    closeSocket(server);
    return 0;
}
