FeatureScript {{STD}};
import(path : "onshape/std/common.fs", version : "{{STD}}.0");

/**
 * {{NAME}}: a parametric block on the Top plane. Replace the body with your feature.
 * Rules this template follows: ASCII only in strings, every definition.* field is declared in the precondition,
 * every operation has its own id, and inputs are checked before geometry is made.
 */
annotation { "Feature Type Name" : "{{NAME}}", "Feature Type Description" : "Creates a block from width, depth and height." }
export const {{FEATURE}} = defineFeature(function(context is Context, id is Id, definition is map)
    precondition
    {
        annotation { "Name" : "Width" }
        isLength(definition.width, LENGTH_BOUNDS);

        annotation { "Name" : "Depth" }
        isLength(definition.depth, LENGTH_BOUNDS);

        annotation { "Name" : "Height" }
        isLength(definition.height, LENGTH_BOUNDS);

        annotation { "Name" : "Centered", "Default" : true }
        definition.centered is boolean;
    }
    {
        const x0 = definition.centered ? -definition.width / 2 : 0 * meter;
        const y0 = definition.centered ? -definition.depth / 2 : 0 * meter;

        var sketch1 = newSketchOnPlane(context, id + "sketch1", { "sketchPlane" : XY_PLANE });
        skRectangle(sketch1, "rectangle1", {
                "firstCorner" : vector(x0, y0),
                "secondCorner" : vector(x0 + definition.width, y0 + definition.depth)
        });
        skSolve(sketch1);

        opExtrude(context, id + "extrude1", {
                "entities" : qSketchRegion(id + "sketch1"),
                "direction" : Z_DIRECTION,
                "endBound" : BoundingType.BLIND,
                "endDepth" : definition.height
        });
    }, { width : 40 * millimeter, depth : 20 * millimeter, height : 10 * millimeter, centered : true });
