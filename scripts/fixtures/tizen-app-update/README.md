Throw-away signing identities for the Tizen self-update tests. They are not
Samsung certificates and sign nothing outside these tests.

- `author-forge.p12`, `distributor-forge.p12`: node-forge 1.3.1
  `pkcs12.toPkcs12Asn1(key, [leaf, ca], password, { generateLocalKeyId: true,
friendlyName: "UserCertificate" })`, the call tizen.js uses for Samsung
  identities (PBES2, PBKDF2-HMAC-SHA1, AES-128-CBC, certificates unencrypted).
- `author-openssl.p12`: `openssl pkcs12 -export -keypbe AES-128-CBC -certpbe NONE`
  for the same author key (PBKDF2-HMAC-SHA256).
- `author-3des.p12`: node-forge with `{ algorithm: "3des" }`, a format the TV
  side does not read.
- `identities.json`: the password and each chain (leaf first, base64 DER).
- `signer/unsigned-widget.bin`: a small unsigned widget ZIP (named `.bin`
  because the repository ignores `*.wgt` and `*.zip`), and the
  `author-signature.xml` and `signature1.xml` that NuvioTVSmart-Installer's
  `src/vendor/tizen-js/src/packageSigner.js` writes for it with these
  identities.
