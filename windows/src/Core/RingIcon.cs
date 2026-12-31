namespace Tokenomics.Core;

/// One ring: how full it is and how far through its window we are, both 0 to 1.
public readonly record struct Ring(double Fill, double Pace = 0);

/// Draws the taskbar rings. Plain maths rather than Windows drawing calls, so the icon can be
/// checked on any computer and looks the same on every one.
public static class RingIcon
{
    const double Track = 0.20, OuterFill = 0.55, InnerFill = 0.70;

    /// Opacity of each pixel, row by row; the caller paints it white or black to suit the taskbar.
    /// Short window inside, long window outside. A service with one window gets one thicker ring.
    /// Each size is drawn on its own: a shrunken large icon turns to mush at 16 px.
    public static byte[] Render(int size, Ring shortWindow, Ring? longWindow)
    {
        var unit = size / 16.0;
        var pixels = new double[size * size];
        if (longWindow is { } outer)
        {
            Draw(outer, 6.75 * unit, 2 * unit, OuterFill);
            Draw(shortWindow, 3.75 * unit, 2 * unit, InnerFill);
        }
        else Draw(shortWindow, 5.5 * unit, 4 * unit, (OuterFill + InnerFill) / 2);
        return [.. pixels.Select(p => (byte)Math.Round(p * 255))];

        void Draw(Ring ring, double radius, double stroke, double fillOpacity)
        {
            var fill = double.IsNaN(ring.Fill) ? 0 : Math.Clamp(ring.Fill, 0, 1);
            // Below 24 px the pace dot is a smudge. At the very start or end it says nothing.
            var showDot = size >= 24 && ring.Pace is > 0.01 and < 0.99;
            // Moved half a pixel at most, so its edges land on whole pixels and its outline stays clear.
            var (dotX, dotY) = Point(ring.Pace, radius);
            var offset = Math.Round(stroke) % 2 / 2;
            (dotX, dotY) = (Math.Round(dotX - offset) + offset, Math.Round(dotY - offset) + offset);
            var (startX, startY) = Point(0, radius);
            var (endX, endY) = Point(fill, radius);
            for (var i = 0; i < pixels.Length; i++)
            {
                var (x, y) = (i % size + 0.5 - size / 2.0, i / size + 0.5 - size / 2.0);
                var fromLine = Math.Abs(Math.Sqrt(x * x + y * y) - radius);
                Blend(i, fromLine, stroke / 2, Track);
                if (fill > 0)
                {
                    // Turn clockwise from 12 o'clock, 0 to 1. Past the end, measure to the round caps.
                    var turn = (Math.Atan2(x, -y) / Math.Tau + 1) % 1;
                    var distance = turn <= fill ? fromLine : Math.Min(Distance(x, y, startX, startY), Distance(x, y, endX, endY));
                    Blend(i, distance, stroke / 2, fillOpacity);
                }
                if (!showDot) continue;
                // As wide as its ring, with a clear one-pixel outline: the taskbar shows through it, so
                // the dot stands out from the fill on light and dark alike.
                var fromDot = Distance(x, y, dotX, dotY);
                pixels[i] *= 1 - Math.Clamp(stroke / 2 + 1 - fromDot + 0.5, 0, 1);
                Blend(i, fromDot, stroke / 2, 1);
            }
        }

        // Paints over what's there, softening the edge across one pixel.
        void Blend(int i, double distance, double halfWidth, double opacity) =>
            pixels[i] += (1 - pixels[i]) * opacity * Math.Clamp(halfWidth - distance + 0.5, 0, 1);
    }

    static (double X, double Y) Point(double turn, double radius) =>
        (radius * Math.Sin(turn * Math.Tau), -radius * Math.Cos(turn * Math.Tau));

    static double Distance(double x, double y, double x2, double y2) => Math.Sqrt((x - x2) * (x - x2) + (y - y2) * (y - y2));
}
