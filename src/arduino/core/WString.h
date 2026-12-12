// Arduino 的 String（常用的部分）。
#pragma once
#include "Arduino.h"

class String {
 public:
  String(const char* s = "") { set(s ? s : "", s ? strlen(s) : 0); }
  String(const String& o) { set(o.p, o.n); }
  String(String&& o) : p(o.p), n(o.n), cap(o.cap) { o.p = nullptr; o.n = o.cap = 0; }
  explicit String(char c) { char b[2] = {c, 0}; set(b, 1); }
  String(int v, unsigned char base = 10) { num((long long)v, base); }
  String(unsigned int v, unsigned char base = 10) { unum(v, base); }
  String(long v, unsigned char base = 10) { num((long long)v, base); }
  String(unsigned long v, unsigned char base = 10) { unum(v, base); }
  String(long long v, unsigned char base = 10) { num(v, base); }
  String(unsigned long long v, unsigned char base = 10) { unum(v, base); }
  String(float v, unsigned char digits = 2) { flt(v, digits); }
  String(double v, unsigned char digits = 2) { flt(v, digits); }
  ~String() { free(p); }
  String& operator=(const String& o) { if (this != &o) set(o.p, o.n); return *this; }
  String& operator=(const char* s) { set(s ? s : "", s ? strlen(s) : 0); return *this; }
  String& operator+=(const String& o) { return append(o.p, o.n); }
  String& operator+=(const char* s) { return s ? append(s, strlen(s)) : *this; }
  String& operator+=(char c) { return append(&c, 1); }
  template <class T> String& operator+=(T v) { String s(v); return append(s.p, s.n); }
  template <class T> String& concat(const T& v) { return *this += v; }
  unsigned int length() const { return n; }
  const char* c_str() const { return p ? p : ""; }
  char charAt(unsigned int i) const { return i < n ? p[i] : 0; }
  char operator[](unsigned int i) const { return charAt(i); }
  char& operator[](unsigned int i) { static char dummy; return i < n ? p[i] : dummy; }
  void setCharAt(unsigned int i, char c) { if (i < n) p[i] = c; }
  bool operator==(const String& o) const { return n == o.n && memcmp(c_str(), o.c_str(), n) == 0; }
  bool operator==(const char* s) const { return strcmp(c_str(), s ? s : "") == 0; }
  bool operator!=(const String& o) const { return !(*this == o); }
  bool operator!=(const char* s) const { return !(*this == s); }
  bool operator<(const String& o) const { return strcmp(c_str(), o.c_str()) < 0; }
  bool equals(const String& o) const { return *this == o; }
  bool equalsIgnoreCase(const String& o) const { return n == o.n && strncasecmp(c_str(), o.c_str(), n) == 0; }
  bool startsWith(const String& o) const { return o.n <= n && memcmp(c_str(), o.c_str(), o.n) == 0; }
  bool endsWith(const String& o) const { return o.n <= n && memcmp(c_str() + n - o.n, o.c_str(), o.n) == 0; }
  int indexOf(char c, unsigned int from = 0) const { for (unsigned int i = from; i < n; i++) if (p[i] == c) return i; return -1; }
  int indexOf(const String& s, unsigned int from = 0) const { if (from > n) return -1; const char* f = strstr(c_str() + from, s.c_str()); return f ? (int)(f - c_str()) : -1; }
  int lastIndexOf(char c) const { for (int i = (int)n - 1; i >= 0; i--) if (p[i] == c) return i; return -1; }
  String substring(unsigned int from, unsigned int to = 0xffffffff) const {
    if (to > n) to = n;
    if (from > to) { unsigned int t = from; from = to; to = t; }
    String r; r.set(c_str() + from, to - from); return r;
  }
  void trim() {
    unsigned int a = 0, b = n;
    while (a < b && isspace((unsigned char)p[a])) a++;
    while (b > a && isspace((unsigned char)p[b - 1])) b--;
    String t = substring(a, b); *this = t;
  }
  void toUpperCase() { for (unsigned int i = 0; i < n; i++) p[i] = toupper((unsigned char)p[i]); }
  void toLowerCase() { for (unsigned int i = 0; i < n; i++) p[i] = tolower((unsigned char)p[i]); }
  void replace(const String& a, const String& b) {
    if (!a.n) return;
    String out; unsigned int i = 0;
    while (i < n) { if (i + a.n <= n && memcmp(p + i, a.p, a.n) == 0) { out += b; i += a.n; } else out += p[i++]; }
    *this = out;
  }
  void remove(unsigned int index, unsigned int count = 0xffffffff) {
    if (index >= n) return;
    if (count > n - index) count = n - index;
    memmove(p + index, p + index + count, n - index - count + 1); n -= count;
  }
  long toInt() const { return atol(c_str()); }
  float toFloat() const { return (float)atof(c_str()); }
  double toDouble() const { return atof(c_str()); }
  void reserve(unsigned int k) { grow(k); }

  friend String operator+(const String& a, const String& b) { String r(a); r += b; return r; }
  friend String operator+(const String& a, const char* b) { String r(a); r += b; return r; }
  friend String operator+(const char* a, const String& b) { String r(a); r += b; return r; }
  template <class T> friend String operator+(const String& a, T b) { String r(a); r += b; return r; }

 private:
  char* p = nullptr;
  unsigned int n = 0, cap = 0;
  static int isspace(int c) { return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' || c == '\v'; }
  static int toupper(int c) { return c >= 'a' && c <= 'z' ? c - 32 : c; }
  static int tolower(int c) { return c >= 'A' && c <= 'Z' ? c + 32 : c; }
  void grow(unsigned int k) { if (k + 1 <= cap) return; cap = k + 16; p = (char*)realloc(p, cap); }
  void set(const char* s, unsigned int k) { grow(k); memmove(p, s, k); p[k] = 0; n = k; }
  String& append(const char* s, unsigned int k) { grow(n + k); memmove(p + n, s, k); n += k; p[n] = 0; return *this; }
  void unum(unsigned long long v, unsigned char base) {
    if (base < 2) base = 10;
    char b[66]; int i = 65; b[i] = 0;
    do { int d = v % base; b[--i] = d < 10 ? '0' + d : 'a' + d - 10; v /= base; } while (v);
    set(b + i, 65 - i);
  }
  void num(long long v, unsigned char base) {
    if (base == 10 && v < 0) { unum(0ULL - (unsigned long long)v, 10); String m("-"); m += *this; *this = m; }
    else unum(base == 10 ? (unsigned long long)v : (unsigned long)(long)v, base);
  }
  void flt(double v, unsigned char digits) { char b[48]; snprintf(b, sizeof b, "%.*f", digits, v); set(b, strlen(b)); }
};

inline size_t Print::print(const String& s) { return write((const uint8_t*)s.c_str(), s.length()); }
