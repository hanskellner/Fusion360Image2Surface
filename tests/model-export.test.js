'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ModelExport = require('../js/ModelExport.js');

function parseGLB(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    assert.equal(view.getUint32(0, true), 0x46546C67);
    assert.equal(view.getUint32(4, true), 2);
    assert.equal(view.getUint32(8, true), bytes.byteLength);

    const jsonLength = view.getUint32(12, true);
    assert.equal(view.getUint32(16, true), 0x4E4F534A);
    const jsonText = new TextDecoder()
        .decode(bytes.subarray(20, 20 + jsonLength))
        .trimEnd();
    const binaryHeader = 20 + jsonLength;
    const binaryLength = view.getUint32(binaryHeader, true);
    assert.equal(view.getUint32(binaryHeader + 4, true), 0x004E4942);

    return {
        json: JSON.parse(jsonText),
        binary: bytes.subarray(binaryHeader + 8, binaryHeader + 8 + binaryLength)
    };
}

test('prepareMesh triangulates, removes unsafe faces, normalizes winding, and preserves colors', () => {
    const result = {
        positions: new Float32Array([
            0, 0, 0,
            0, 1, 0,
            1, 1, 1,
            1, 0, 0,
            2, 0, 0
        ]),
        colors: new Float32Array([
            1, 0, 0,
            0, 1, 0,
            0, 0, 1,
            1, 1, 0,
            2, -1, 0.5
        ]),
        faces: [
            [0, 1, 2, 3],
            [0, 0, 1],
            [0, 1, 99],
            [0, 3, 4]
        ]
    };

    const mesh = ModelExport.prepareMesh(result);
    assert.equal(mesh.positions.length, 12);
    assert.equal(mesh.indices.length, 6);
    assert.deepEqual(Array.from(mesh.colors.slice(0, 3)), [1, 0, 0]);

    for (let i = 0; i < mesh.indices.length; i += 3) {
        const ia = mesh.indices[i] * 3;
        const ib = mesh.indices[i + 1] * 3;
        const ic = mesh.indices[i + 2] * 3;
        const abx = mesh.positions[ib] - mesh.positions[ia];
        const aby = mesh.positions[ib + 1] - mesh.positions[ia + 1];
        const acx = mesh.positions[ic] - mesh.positions[ia];
        const acy = mesh.positions[ic + 1] - mesh.positions[ia + 1];
        assert.ok(abx * acy - aby * acx > 0);
    }

    for (const normal of mesh.normals)
        assert.ok(Number.isFinite(normal));
    for (let i = 2; i < mesh.normals.length; i += 3)
        assert.ok(mesh.normals[i] > 0);
});

test('prepareMesh rejects malformed buffers and drops non-finite vertices', () => {
    assert.throws(
        () => ModelExport.prepareMesh({ positions: [0, 0], colors: [1, 1], faces: [] }),
        /matching RGB\/XYZ triples/
    );

    const mesh = ModelExport.prepareMesh({
        positions: [0, 0, 0, 1, 0, 0, 0, 1, Number.NaN],
        colors: [1, 1, 1, 1, 1, 1, 1, 1, 1],
        faces: [[0, 1, 2]]
    });
    assert.equal(mesh.indices.length, 0);
    assert.equal(mesh.positions.length, 0);
});

test('unit conversion covers every supported standalone unit', () => {
    assert.equal(ModelExport.unitToMeters('mm'), 0.001);
    assert.equal(ModelExport.unitToMeters('cm'), 0.01);
    assert.equal(ModelExport.unitToMeters('m'), 1);
    assert.equal(ModelExport.unitToMeters('in'), 0.0254);
    assert.equal(ModelExport.unitToMeters('ft'), 0.3048);
    assert.throws(() => ModelExport.unitToMeters('yards'), /unsupported unit/);
});

test('OBJ includes units, Z-up metadata, normals, triangles, and RGB vertex colors', () => {
    const mesh = ModelExport.prepareMesh({
        positions: [0, 0, 0, 1, 0, 0, 0, 1, 1],
        colors: [1, 0.25, 0, 0, 1, 0, 0, 0, 1],
        faces: [[0, 1, 2]]
    });
    const obj = ModelExport.createOBJ(mesh, { unit: 'in', name: '../unsafe moon.png' });

    assert.match(obj, /# Units = in/);
    assert.match(obj, /# Axis = right-handed Z-up/);
    assert.match(obj, /^v 0\.000000 0\.000000 0\.000000 1\.000000 0\.250000 0\.000000$/m);
    assert.match(obj, /^vn /m);
    assert.match(obj, /^f 1\/\/1 2\/\/2 3\/\/3$/m);
    assert.equal(ModelExport.sanitizeBaseName('../unsafe moon.png'), 'unsafe-moon');
});

test('GLB contains colored indexed geometry in meters and Y-up coordinates', () => {
    const mesh = ModelExport.prepareMesh({
        positions: [1, 2, 3, 2, 2, 3, 1, 3, 3],
        colors: [0.5, 0, 0, 0, 1, 0, 0, 0, 1],
        faces: [[0, 1, 2]]
    });
    const parsed = parseGLB(ModelExport.createGLB(mesh, { unit: 'mm', name: 'sample.png' }));
    const gltf = parsed.json;

    assert.equal(gltf.asset.version, '2.0');
    assert.equal(gltf.asset.extras.sourceUnit, 'mm');
    assert.equal(gltf.asset.extras.exportedUnit, 'meter');
    assert.equal(gltf.asset.extras.exportedAxis, 'right-handed Y-up');
    assert.equal(gltf.asset.extras.vertexColors, true);
    assert.deepEqual(gltf.meshes[0].primitives[0].attributes, {
        POSITION: 0,
        NORMAL: 1,
        COLOR_0: 2
    });
    assert.equal(gltf.accessors[0].count, 3);
    assert.equal(gltf.accessors[3].count, 3);

    const positionView = gltf.bufferViews[0];
    const position = new Float32Array(
        parsed.binary.buffer,
        parsed.binary.byteOffset + positionView.byteOffset,
        positionView.byteLength / 4
    );
    assert.ok(Math.abs(position[0] - 0.001) < 1e-8);
    assert.ok(Math.abs(position[1] - 0.003) < 1e-8);
    assert.ok(Math.abs(position[2] + 0.002) < 1e-8);

    const colorView = gltf.bufferViews[2];
    const colors = new Float32Array(
        parsed.binary.buffer,
        parsed.binary.byteOffset + colorView.byteOffset,
        colorView.byteLength / 4
    );
    assert.ok(Math.abs(colors[0] - 0.21404114) < 1e-7);
    assert.equal(colors[1], 0);
    assert.equal(colors[2], 0);
});
