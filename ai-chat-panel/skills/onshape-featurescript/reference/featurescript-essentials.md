# FeatureScript essentials

Names below were checked against the Onshape standard library source (std 2960, mirrored at `~/dev/tools/onshape-std` when present; clone it with `git clone --depth 1 https://github.com/javawizard/onshape-std-library-mirror ~/dev/tools/onshape-std`). The mirror lags Onshape's current std and replaces version numbers with a placeholder, so use it for reading, not for versions. Official reference: https://cad.onshape.com/FsDoc/ . When a name is not here, `rg` the std source for it before using it.

## Skeleton

```
FeatureScript 2960;
import(path : "onshape/std/common.fs", version : "2960.0");

annotation { "Feature Type Name" : "My feature" }
export const myFeature = defineFeature(function(context is Context, id is Id, definition is map)
    precondition
    {
        // parameters
    }
    {
        // body
    }, { /* defaults */ });
```
Header and import numbers match the studio you are editing.

## Parameters (precondition)

```
annotation { "Name" : "Length" }
isLength(definition.length, LENGTH_BOUNDS);

annotation { "Name" : "Count" }
isInteger(definition.count, POSITIVE_COUNT_BOUNDS);

annotation { "Name" : "Angle" }
isAngle(definition.angle, ANGLE_360_BOUNDS);

annotation { "Name" : "Flip", "Default" : true }
definition.flip is boolean;

annotation { "Name" : "Faces", "Filter" : EntityType.FACE && GeometryType.PLANE }
definition.faces is Query;

annotation { "Name" : "Mode" }
definition.mode is MyMode;          // an enum, see below
```
- Bounds: `LENGTH_BOUNDS`, `BLEND_BOUNDS` (fillet-like small lengths), `ANGLE_360_BOUNDS`, `POSITIVE_COUNT_BOUNDS`, `REAL_BOUNDS`. Look in `valueBounds.fs` for the rest.
- Conditional parameters: wrap in `if (definition.mode == MyMode.A) { ... }`.
- Groups: `annotation { "Group Name" : "Advanced", "Collapsed By Default" : true }` then `definition.advanced is boolean;` then indented parameters inside `if (definition.advanced) { ... }`. Study `extrude.fs` for the exact idiom.
- Hide a computed value: `"UIHint" : UIHint.ALWAYS_HIDDEN`.
- Enum with labels:
```
export enum MyMode
{
    annotation { "Name" : "Mode A" }
    A,
    annotation { "Name" : "Mode B" }
    B
}
```
- Reuse std predicates where the std feature does: `booleanStepTypePredicate(definition)` gives the New/Add/Remove/Intersect UI.

## Units and math

`5 * millimeter`, `90 * degree`, `vector(1, 0, 0)`, `vector(x, y)` for 2D, `vector(x, y, z) * millimeter` for a 3D point. Divide a length by a length to get a number. `stripUnits(value)` turns a unit value into a number in meters (or radians). `min`, `max`, `abs`, `floor`, `ceil`, `sqrt`, `sin`, `cos` are available. Do not compare a length to a bare number.

## Queries and geometry access

```
const faces = evaluateQuery(context, definition.faces);   // array of Query
if (size(faces) == 0) throw regenError("Select at least one face.", ["faces"]);
const plane = evPlane(context, { "face" : faces[0] });     // Plane
const box = evBox3d(context, { "topology" : qEverything(EntityType.BODY) });
const made = qCreatedBy(id + "extrude1", EntityType.BODY);  // bodies made by an op
```
`qNthElement(query, n)`, `qUnion([...])`, `qSubtraction(a, b)`, `qOwnedByBody`, `qAdjacent` exist; `rg 'export function q' query.fs` lists them. `evDistance`, `evAxis`, `evPlane`, `evBox3d` are in `evaluate.fs`.

## Making geometry

Sketch then extrude (matches `templates/feature.fs`):
```
var sketch1 = newSketchOnPlane(context, id + "sketch1", { "sketchPlane" : XY_PLANE });
skRectangle(sketch1, "rectangle1", { "firstCorner" : vector(0, 0) * millimeter, "secondCorner" : vector(40, 20) * millimeter });
skCircle(sketch1, "circle1", { "center" : vector(10, 10) * millimeter, "radius" : 3 * millimeter });
skSolve(sketch1);
opExtrude(context, id + "extrude1", {
        "entities" : qSketchRegion(id + "sketch1"),
        "direction" : Z_DIRECTION,
        "endBound" : BoundingType.BLIND,
        "endDepth" : 10 * millimeter
});
```
`opExtrude` makes a new body. Combine with `opBoolean(context, id + "boolean1", { "tools" : qCreatedBy(id + "extrude1", EntityType.BODY), "targets" : definition.target, "operationType" : BooleanOperationType.SUBTRACTION })`. For a feature with the usual New/Add/Remove menu, follow `extrude.fs` and `boolean.fs` (`booleanStepTypePredicate`, `processNewBodyIfNeeded`).
Other ops: `opFillet`, `opChamfer`, `opPattern`, `opTransform`, `opDeleteBodies`, `opHole`. Read their doc comments in `geomOperations.fs` for the exact map fields before calling them.

Build features out of std features when you can: `fCuboid`, `extrude`, `fillet` are callable as `extrude(context, id + "ex", { ... })` with the same map as the dialog; their definitions show the fields.

## Errors, warnings, status

```
throw regenError("Wall is too thick for the width.", ["wall"]);   // red; second argument highlights parameters
reportFeatureWarning(context, id, "Very thin walls may not print.");
reportFeatureInfo(context, id, "Created 6 holes.");
var value = try silent(riskyCall());                              // undefined if it throws
```
Check inputs first, build second. A clear message beats a failing op.

## Loops, ids, patterns

```
for (var i = 0; i < definition.count; i += 1)
{
    opExtrude(context, id + unstableIdComponent(i), { ... });
}
```
Use `id + "name"` for fixed ops and `unstableIdComponent(i)` for ops in loops. Std patterns (`linearPattern`, `circularPattern`) accept the same maps as their dialogs; prefer them to hand-built loops of transforms.

## Manipulators, editing logic, computed values

- `"Manipulator Change Function" : "fn"` and `"Editing Logic Function" : "fn"` in the feature annotation run when the user drags a manipulator or changes a parameter. Copy the signature from a std feature (`bodyDraft.fs` shows both).
- `setFeatureComputedParameter(context, id, { "name" : "value", "value" : x })` publishes a computed value that later features and variables can use.

## Testing

- Always keep a test Part Studio with the feature applied to the cases listed in the spec.
- Read feature status with `onshape-fs features --partstudio <id>`.
- For pure logic (math, string and array helpers) you can run FeatureScript locally with community interpreters (for example https://github.com/asib/featurescript-engine) but they do not run geometry; Onshape is the only authority on geometry.
- Keep a `FEATURES.md` with each feature's parameters, expected results and known limits.

## Common failures

| Symptom | Cause | Fix |
|---|---|---|
| "Could not identify parameter id" | `definition.x` used but not declared in the precondition | Declare it, or remove it |
| Push rejected, "Nonconforming feature function" | The function signature or return does not match `defineFeature` conventions | Copy the skeleton above exactly |
| Feature missing from the toolbar | No `Feature Type Name` annotation, or the studio is not versioned/inserted | Add the annotation; insert from the studio |
| Annotation does nothing | Misspelled annotation key (silently ignored) | Run `onshape-fs lint` |
| Works, then errors after a std update | The file pins `version : "<std>.0"`; behaviour changes between versions | Keep the pinned version; upgrade deliberately and test |
| Dialog shows raw ids | Missing `"Name"` annotation | Add it to each parameter |
| Op fails with "Id already used" | Two operations share an id | Give each its own id |
