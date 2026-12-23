// Give a copy of node.exe stikfix's own product details, so Windows shows what the program
// is, and code signing can check that a file is ours and which version it is.
//
// Changing the file breaks Node's own signature, so that is dropped. This has to happen
// before the SEA blob is injected and before our signature is added.

import { NtExecutable, NtExecutableResource, Resource } from 'resedit';

export const PRODUCT_NAME = 'Stikfix';

/** @param {Uint8Array} exe  @param {string} version x.y.z  @returns {Buffer} */
export function stampExe(exe, version) {
  const program = NtExecutable.from(exe, { ignoreCert: true });
  const resources = NtExecutableResource.from(program);
  const [info] = Resource.VersionInfo.fromEntries(resources.entries);
  if (!info) throw new Error('the executable has no version information');

  const [first] = info.getAllLanguagesForStringValues();
  const node = { ...info.getStringValues(first) };
  info.setFileVersion(`${version}.0`);
  info.setProductVersion(`${version}.0`);
  for (const language of info.getAllLanguagesForStringValues()) {
    info.setStringValues(language, {
      ProductName: PRODUCT_NAME,
      ProductVersion: version,
      FileVersion: version,
      FileDescription: 'Stikfix host',
      CompanyName: 'Omer Nesher',
      InternalName: 'stikfix-host',
      OriginalFilename: 'stikfix-host.exe',
      LegalCopyright: 'MIT License. Copyright Omer Nesher.',
      Comments: `Built on Node.js ${node.ProductVersion}. ${node.LegalCopyright}`,
    });
  }
  info.outputToResourceEntries(resources.entries);
  resources.outputResource(program);
  return Buffer.from(program.generate());
}
