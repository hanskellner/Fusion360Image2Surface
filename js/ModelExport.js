//
// ModelExport.js
//
// Standalone mesh preparation and OBJ/GLB serialization. Fusion continues to
// use the legacy OBJ path in Utils.js; this module is only used for downloads.
//
/*!
Copyright (C) 2015-2026 Hans Kellner: https://github.com/hanskellner/Fusion360Image2Surface
MIT License: See https://github.com/hanskellner/Fusion360Image2Surface/LICENSE.md
*/

(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports)
        module.exports = api;
    root.ModelExport = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    var UNIT_TO_METERS = {
        mm: 0.001,
        cm: 0.01,
        m: 1,
        in: 0.0254,
        ft: 0.3048
    };
    var AREA_EPSILON_SQUARED = 1e-20;
    var PROJECTED_AREA_EPSILON = 1e-12;

    function finiteNumber(value) {
        return typeof value === 'number' && Number.isFinite(value);
    }

    function clampColor(value) {
        if (!finiteNumber(value))
            return 0;
        return Math.max(0, Math.min(1, value));
    }

    function crossForTriangle(positions, ia, ib, ic) {
        var a = ia * 3, b = ib * 3, c = ic * 3;
        var abx = positions[b] - positions[a];
        var aby = positions[b + 1] - positions[a + 1];
        var abz = positions[b + 2] - positions[a + 2];
        var acx = positions[c] - positions[a];
        var acy = positions[c + 1] - positions[a + 1];
        var acz = positions[c + 2] - positions[a + 2];
        return [
            aby * acz - abz * acy,
            abz * acx - abx * acz,
            abx * acy - aby * acx
        ];
    }

    function validSourceVertex(positions, colors, index, vertexCount) {
        if (!Number.isInteger(index) || index < 0 || index >= vertexCount)
            return false;
        var base = index * 3;
        return finiteNumber(positions[base]) &&
            finiteNumber(positions[base + 1]) &&
            finiteNumber(positions[base + 2]) &&
            finiteNumber(colors[base]) &&
            finiteNumber(colors[base + 1]) &&
            finiteNumber(colors[base + 2]);
    }

    function prepareMesh(result) {
        if (!result || !result.positions || !result.colors || !Array.isArray(result.faces))
            throw new Error('ModelExport.prepareMesh: positions, colors, and faces are required');
        if (result.positions.length % 3 !== 0 || result.colors.length !== result.positions.length)
            throw new Error('ModelExport.prepareMesh: positions and colors must contain matching RGB/XYZ triples');

        var positions = result.positions;
        var colors = result.colors;
        var vertexCount = positions.length / 3;
        var sourceTriangles = [];

        result.faces.forEach(function (face) {
            if (!face || face.length < 3)
                return;

            for (var corner = 1; corner < face.length - 1; ++corner) {
                var triangle = [face[0], face[corner], face[corner + 1]];
                if (!validSourceVertex(positions, colors, triangle[0], vertexCount) ||
                    !validSourceVertex(positions, colors, triangle[1], vertexCount) ||
                    !validSourceVertex(positions, colors, triangle[2], vertexCount))
                    continue;
                if (triangle[0] === triangle[1] ||
                    triangle[1] === triangle[2] ||
                    triangle[2] === triangle[0])
                    continue;

                var cross = crossForTriangle(positions, triangle[0], triangle[1], triangle[2]);
                var areaSquared = cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2];
                if (areaSquared <= AREA_EPSILON_SQUARED ||
                    Math.abs(cross[2]) <= PROJECTED_AREA_EPSILON)
                    continue;

                // Every source pattern is a height field in XY. Normalize its
                // face direction toward +Z before computing final normals.
                if (cross[2] < 0) {
                    var swap = triangle[1];
                    triangle[1] = triangle[2];
                    triangle[2] = swap;
                }
                sourceTriangles.push(triangle);
            }
        });

        var indexMap = new Map();
        var compactPositions = [];
        var compactColors = [];
        var compactIndices = [];

        function compactIndex(sourceIndex) {
            if (indexMap.has(sourceIndex))
                return indexMap.get(sourceIndex);
            var targetIndex = compactPositions.length / 3;
            var base = sourceIndex * 3;
            compactPositions.push(positions[base], positions[base + 1], positions[base + 2]);
            compactColors.push(
                clampColor(colors[base]),
                clampColor(colors[base + 1]),
                clampColor(colors[base + 2])
            );
            indexMap.set(sourceIndex, targetIndex);
            return targetIndex;
        }

        sourceTriangles.forEach(function (triangle) {
            compactIndices.push(
                compactIndex(triangle[0]),
                compactIndex(triangle[1]),
                compactIndex(triangle[2])
            );
        });

        var normalValues = new Float64Array(compactPositions.length);
        for (var i = 0; i < compactIndices.length; i += 3) {
            var ia = compactIndices[i], ib = compactIndices[i + 1], ic = compactIndices[i + 2];
            var faceNormal = crossForTriangle(compactPositions, ia, ib, ic);
            [ia, ib, ic].forEach(function (index) {
                var base = index * 3;
                normalValues[base] += faceNormal[0];
                normalValues[base + 1] += faceNormal[1];
                normalValues[base + 2] += faceNormal[2];
            });
        }

        var compactNormals = new Float32Array(compactPositions.length);
        for (var n = 0; n < compactPositions.length; n += 3) {
            var nx = normalValues[n], ny = normalValues[n + 1], nz = normalValues[n + 2];
            var length = Math.sqrt(nx * nx + ny * ny + nz * nz);
            if (length > 1e-12) {
                compactNormals[n] = nx / length;
                compactNormals[n + 1] = ny / length;
                compactNormals[n + 2] = nz / length;
            } else {
                compactNormals[n + 2] = 1;
            }
        }

        return {
            positions: new Float32Array(compactPositions),
            colors: new Float32Array(compactColors),
            normals: compactNormals,
            indices: new Uint32Array(compactIndices)
        };
    }

    function unitToMeters(unit) {
        if (!Object.prototype.hasOwnProperty.call(UNIT_TO_METERS, unit))
            throw new Error('ModelExport: unsupported unit "' + unit + '"');
        return UNIT_TO_METERS[unit];
    }

    function sanitizeBaseName(filename) {
        var name = String(filename || '').replace(/^.*[\\/]/, '');
        var dot = name.lastIndexOf('.');
        if (dot > 0)
            name = name.slice(0, dot);
        name = name.replace(/[^A-Za-z0-9._-]+/g, '-')
            .replace(/^[.-]+|[.-]+$/g, '')
            .slice(0, 80);
        return name || 'image-surface';
    }

    function fixed(value) {
        return Number(value).toFixed(6);
    }

    function createOBJ(mesh, options) {
        options = options || {};
        var unit = options.unit || 'mm';
        unitToMeters(unit);
        var name = sanitizeBaseName(options.name);
        var lines = [
            '# Generated by Image2Surface for ' + name,
            '# Units = ' + unit,
            '# Axis = right-handed Z-up',
            '# Vertex colors = RGB values appended to each v record',
            '# Face count = ' + (mesh.indices.length / 3),
            '# Vertex count = ' + (mesh.positions.length / 3),
            ''
        ];

        for (var i = 0; i < mesh.positions.length; i += 3) {
            lines.push('v ' +
                fixed(mesh.positions[i]) + ' ' +
                fixed(mesh.positions[i + 1]) + ' ' +
                fixed(mesh.positions[i + 2]) + ' ' +
                fixed(mesh.colors[i]) + ' ' +
                fixed(mesh.colors[i + 1]) + ' ' +
                fixed(mesh.colors[i + 2]));
        }
        for (var n = 0; n < mesh.normals.length; n += 3) {
            lines.push('vn ' +
                fixed(mesh.normals[n]) + ' ' +
                fixed(mesh.normals[n + 1]) + ' ' +
                fixed(mesh.normals[n + 2]));
        }
        for (var f = 0; f < mesh.indices.length; f += 3) {
            var a = mesh.indices[f] + 1;
            var b = mesh.indices[f + 1] + 1;
            var c = mesh.indices[f + 2] + 1;
            lines.push('f ' + a + '//' + a + ' ' + b + '//' + b + ' ' + c + '//' + c);
        }
        lines.push('', '# End ' + name, '');
        return lines.join('\n');
    }

    function align4(value) {
        return (value + 3) & ~3;
    }

    function typedArrayBytes(array) {
        return new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    }

    function srgbToLinear(value) {
        return value <= 0.04045 ?
            value / 12.92 :
            Math.pow((value + 0.055) / 1.055, 2.4);
    }

    function minMaxVec3(values) {
        var min = [Infinity, Infinity, Infinity];
        var max = [-Infinity, -Infinity, -Infinity];
        for (var i = 0; i < values.length; i += 3) {
            for (var axis = 0; axis < 3; ++axis) {
                min[axis] = Math.min(min[axis], values[i + axis]);
                max[axis] = Math.max(max[axis], values[i + axis]);
            }
        }
        return { min: min, max: max };
    }

    function createGLB(mesh, options) {
        options = options || {};
        var unit = options.unit || 'mm';
        var scale = unitToMeters(unit);
        var vertexCount = mesh.positions.length / 3;
        if (vertexCount === 0 || mesh.indices.length === 0)
            throw new Error('ModelExport.createGLB: mesh contains no triangles');

        var gltfPositions = new Float32Array(mesh.positions.length);
        var gltfNormals = new Float32Array(mesh.normals.length);
        for (var i = 0; i < mesh.positions.length; i += 3) {
            // Proper rotation from right-handed Z-up to right-handed Y-up.
            gltfPositions[i] = mesh.positions[i] * scale;
            gltfPositions[i + 1] = mesh.positions[i + 2] * scale;
            gltfPositions[i + 2] = -mesh.positions[i + 1] * scale;
            gltfNormals[i] = mesh.normals[i];
            gltfNormals[i + 1] = mesh.normals[i + 2];
            gltfNormals[i + 2] = -mesh.normals[i + 1];
        }

        // Image samples are sRGB. glTF vertex colors are linear multipliers, so
        // convert the channels to preserve their intended displayed color.
        var gltfColors = new Float32Array(mesh.colors.length);
        for (var colorIndex = 0; colorIndex < mesh.colors.length; ++colorIndex)
            gltfColors[colorIndex] = srgbToLinear(mesh.colors[colorIndex]);
        var gltfIndices = vertexCount <= 65535 ?
            new Uint16Array(mesh.indices) :
            new Uint32Array(mesh.indices);
        var arrays = [gltfPositions, gltfNormals, gltfColors, gltfIndices];
        var offsets = [];
        var binaryLength = 0;
        arrays.forEach(function (array) {
            binaryLength = align4(binaryLength);
            offsets.push(binaryLength);
            binaryLength += array.byteLength;
        });
        binaryLength = align4(binaryLength);

        var binary = new Uint8Array(binaryLength);
        arrays.forEach(function (array, index) {
            binary.set(typedArrayBytes(array), offsets[index]);
        });

        var bounds = minMaxVec3(gltfPositions);
        var indexComponentType = gltfIndices instanceof Uint16Array ? 5123 : 5125;
        var maxIndex = vertexCount - 1;
        var gltf = {
            asset: {
                version: '2.0',
                generator: 'Autodesk Fusion Image2Surface',
                extras: {
                    source: sanitizeBaseName(options.name),
                    sourceUnit: unit,
                    sourceAxis: 'right-handed Z-up',
                    exportedUnit: 'meter',
                    exportedAxis: 'right-handed Y-up',
                    vertexColors: true
                }
            },
            scene: 0,
            scenes: [{ nodes: [0] }],
            nodes: [{ mesh: 0, name: sanitizeBaseName(options.name) }],
            meshes: [{
                name: sanitizeBaseName(options.name),
                primitives: [{
                    attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 },
                    indices: 3,
                    mode: 4
                }]
            }],
            buffers: [{ byteLength: binary.byteLength }],
            bufferViews: [
                { buffer: 0, byteOffset: offsets[0], byteLength: gltfPositions.byteLength, target: 34962 },
                { buffer: 0, byteOffset: offsets[1], byteLength: gltfNormals.byteLength, target: 34962 },
                { buffer: 0, byteOffset: offsets[2], byteLength: gltfColors.byteLength, target: 34962 },
                { buffer: 0, byteOffset: offsets[3], byteLength: gltfIndices.byteLength, target: 34963 }
            ],
            accessors: [
                { bufferView: 0, componentType: 5126, count: vertexCount, type: 'VEC3', min: bounds.min, max: bounds.max },
                { bufferView: 1, componentType: 5126, count: vertexCount, type: 'VEC3' },
                { bufferView: 2, componentType: 5126, count: vertexCount, type: 'VEC3' },
                { bufferView: 3, componentType: indexComponentType, count: gltfIndices.length, type: 'SCALAR', min: [0], max: [maxIndex] }
            ]
        };

        var jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
        var paddedJsonLength = align4(jsonBytes.length);
        var totalLength = 12 + 8 + paddedJsonLength + 8 + binary.length;
        var output = new Uint8Array(totalLength);
        var view = new DataView(output.buffer);
        view.setUint32(0, 0x46546C67, true); // glTF
        view.setUint32(4, 2, true);
        view.setUint32(8, totalLength, true);
        view.setUint32(12, paddedJsonLength, true);
        view.setUint32(16, 0x4E4F534A, true); // JSON
        output.fill(0x20, 20, 20 + paddedJsonLength);
        output.set(jsonBytes, 20);
        var binaryHeader = 20 + paddedJsonLength;
        view.setUint32(binaryHeader, binary.length, true);
        view.setUint32(binaryHeader + 4, 0x004E4942, true); // BIN
        output.set(binary, binaryHeader + 8);
        return output;
    }

    return {
        prepareMesh: prepareMesh,
        createOBJ: createOBJ,
        createGLB: createGLB,
        sanitizeBaseName: sanitizeBaseName,
        unitToMeters: unitToMeters
    };
});
