# Flutter and REST media contract

Local base `http://127.0.0.1:3001/api/v1` or `http://10.0.2.2:3001/api/v1` for Android emulator debug builds with local cleartext enabled. Production target `https://leaf-and-root-api-demo.vercel.app/api/v1` needs the new release. Native clients send `X-Auth-Transport: bearer` on register/login, save data.token in OS secure storage until logout or data.expiresAt and send Authorization on every private call. Use HTTPS outside local development. Web uses same-origin /api/v1 and HttpOnly cookies. Never embed Blob secrets.

| Gallery G | Access |
|---|---|
| media/products/{productId} | ADMIN, including inactive products |
| media/plants/{plantId} | Owner of an active plant |
| media/submissions/me | Current user only, each photo ID is one submission |

All paths relative to base. Each operation requires authentication except active shop reads.

- GET G returns data.images with id, primary, status, createdAt, mime, size in bytes, width and height. GET products also includes images primary first then oldest.
- POST G with one multipart field file validates, normalizes, saves, reads back and attaches. No separate initialization or confirmation, signed URL, external URL or key attachment. 201 returns data.image. READY means attached, SAVED means private submission without AI or human review.
- Send ?requestId={fresh UUID}. On timeout list and retry with the same UUID and file. Replays return the same photo while attached. Use a fresh UUID after deletion. Add &replace={currentImageId} for atomic replacement. Five per gallery. Static JPEG/PNG/WebP up to 3 MiB, 16 million pixels, 6000 px per side. Output is metadata-stripped WebP up to 1800 px.
- GET G/{id} returns bytes. GET media/shop/{id} is public only while active. No signed links expire. Purge private client caches at logout.
- PATCH G/{id}/primary for product admins. DELETE G/{id} revokes access. Both return 200. Removing primary promotes another photo.
- JSON errors use error.code and error.message. Handle 400 malformed form, 401 expired session (log in), 403 role/CSRF, 404 invisible resource, 409 budget/gallery/retry conflict, 413 payload, 422 invalid image, 429 throttling (wait a minute), 503 storage unavailable. A hosting proxy may return plain text. Default content writes are limited to 20 per minute per user and handler.

## Bash, curl and jq

Set EMAIL and PASSWORD for a test account, PLANT to its plant UUID and use a real leaf.png. Substitute media/products/$PRODUCT for an admin or media/submissions/me for submissions.

```bash
BASE=http://127.0.0.1:3001/api/v1
TOKEN=$(jq -n --arg email "$EMAIL" --arg password "$PASSWORD" '{email:$email,password:$password}' |
  curl -fsS "$BASE/auth/login" -H 'X-Auth-Transport: bearer' -H 'Content-Type: application/json' --data-binary @- | jq -er '.data.token')
G="media/plants/$PLANT"
auth=(-H "Authorization: Bearer $TOKEN")
RID=$(node -p 'crypto.randomUUID()')
ID=$(curl -fsS "${auth[@]}" -F 'file=@leaf.png;type=image/png' "$BASE/$G?requestId=$RID" | jq -er '.data.image.id')
curl -fsS "${auth[@]}" "$BASE/$G"
curl -fsS "${auth[@]}" "$BASE/$G/$ID" -o saved.webp
# Active product only
# curl -fsS "${auth[@]}" -X PATCH "$BASE/$G/$ID/primary"
# curl -fsS "$BASE/media/shop/$ID" -o shop.webp
RID=$(node -p 'crypto.randomUUID()')
NEW=$(curl -fsS "${auth[@]}" -F 'file=@leaf.png;type=image/png' "$BASE/$G?replace=$ID&requestId=$RID" | jq -er '.data.image.id')
curl -fsS "${auth[@]}" -X DELETE "$BASE/$G/$NEW"
unset TOKEN auth
```

## Flutter mobile

Run `flutter pub add http http_parser uuid`. Use the gallery paths above and `const Uuid().v4()` once per intent. Pass the actual MIME type and reuse the UUID for retries.

```dart
import 'dart:convert';
import 'dart:typed_data';
import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart';

const base = 'http://10.0.2.2:3001/api/v1';
Map<String,String> auth(String token) => {'Authorization':'Bearer $token'};
Map<String,dynamic> data(http.Response r) {
  if (r.statusCode < 200 || r.statusCode >= 300) {
    throw Exception('API error ${r.statusCode}');
  }
  return jsonDecode(r.body)['data'] as Map<String,dynamic>;
}
Future<String> login(String email, String password) async {
  final r = await http.post(Uri.parse('$base/auth/login'),
    headers: {'Content-Type':'application/json','X-Auth-Transport':'bearer'},
    body: jsonEncode({'email':email,'password':password}));
  return data(r)['token'] as String;
}
Future<String> upload(String token, String gallery, String path, String mime,
    String requestId, {String? replace}) async {
  final uri = Uri.parse('$base/$gallery').replace(queryParameters:{
    'requestId':requestId, if (replace != null) 'replace':replace});
  final req = http.MultipartRequest('POST',uri)..headers.addAll(auth(token));
  req.files.add(await http.MultipartFile.fromPath('file',path,
      contentType:MediaType.parse(mime)));
  final r = await http.Response.fromStream(await req.send());
  return data(r)['image']['id'] as String;
}
Future<Uint8List> photo(String token,String gallery,String id) async {
  final r = await http.get(Uri.parse('$base/$gallery/$id'),headers:auth(token));
  if (r.statusCode != 200) throw Exception('Image error ${r.statusCode}');
  return r.bodyBytes; // Image.memory(bytes)
}
Future<List<dynamic>> photos(String token,String gallery) async =>
  data(await http.get(Uri.parse('$base/$gallery'),headers:auth(token)))['images'] as List<dynamic>;
Future<void> remove(String token,String gallery,String id) async {
  data(await http.delete(Uri.parse('$base/$gallery/$id'),headers:auth(token)));
}
Future<void> primary(String token,String productId,String id) async {
  data(await http.patch(Uri.parse('$base/media/products/$productId/$id/primary'),
    headers:auth(token)));
}
```
