using Xunit;

namespace Tokenomics.Core.Tests;

public class RingIconTests
{
    static readonly RingColors Dark = RingColors.For(darkTaskbar: true, fullColor: false);

    /// Just the opacity of each pixel.
    static byte[] Render(int size, Ring shortWindow, Ring? longWindow, RingColors? colors = null) =>
        [.. RingIcon.Render(size, shortWindow, longWindow, colors ?? Dark).Where((_, i) => i % 4 == 3)];

    static byte At(byte[] icon, int size, double turn, double radius)
    {
        var (x, y) = (size / 2.0 + radius * Math.Sin(turn * Math.Tau), size / 2.0 - radius * Math.Cos(turn * Math.Tau));
        return icon[(int)y * size + (int)x];
    }

    [Theory]
    [InlineData(16)]
    [InlineData(20)]
    [InlineData(24)]
    [InlineData(32)]
    public void ShortWindowIsTheInnerRingAndFillsClockwise(int size)
    {
        var icon = Render(size, new(0.5), new(0));
        var (inner, outer) = (3.75 * size / 16, 6.75 * size / 16);
        Assert.True(At(icon, size, 0.25, inner) > At(icon, size, 0.75, inner) + 60); // right half filled
        Assert.InRange(Math.Abs(At(icon, size, 0.25, outer) - At(icon, size, 0.75, outer)), 0, 1); // long window empty
    }

    [Fact]
    public void FillStopsAtFullAndSurvivesOddNumbers()
    {
        Assert.Equal(Render(16, new(1), new(1)), Render(16, new(4.2), new(1)));
        Assert.Equal(Render(16, new(0), new(0)), Render(16, new(double.NaN), new(-1)));
    }

    [Fact]
    public void PaceDotOnlyWhereItCanBeSeen()
    {
        Assert.Equal(Render(20, new(0.2), new(0.2)), Render(20, new(0.2, 0.6), new(0.2, 0.6)));
        Assert.NotEqual(Render(24, new(0.2), new(0.2)), Render(24, new(0.2, 0.6), new(0.2, 0.6)));
        Assert.Equal(Render(24, new(0.2), null), Render(24, new(0.2, 1), null));
    }

    [Theory]
    [InlineData(24, false)]
    [InlineData(32, false)]
    [InlineData(24, true)]
    [InlineData(32, true)]
    public void PaceDotStandsOutFromTheFillItSitsOn(int size, bool oneWindow)
    {
        var (radius, stroke) = oneWindow ? (5.5, 4.0) : (3.75, 2.0);
        var icon = Render(size, new(0.75, 0.25), oneWindow ? null : new(0));
        // Down the column through the dot at 3 o'clock: fill, clear gap, solid dot, clear gap, fill.
        var x = (int)(size / 2.0 + radius * size / 16);
        var column = Enumerable.Range(0, size).Select(y => icon[y * size + x]).ToList();
        // The fill never goes above 168, so anything over 200 is the dot.
        var (top, bottom) = (column.FindIndex(p => p > 200), column.FindLastIndex(p => p > 200));
        Assert.InRange(bottom - top + 1, stroke * size / 16 - 1, stroke * size / 16 + 1);
        Assert.True(Math.Min(column[top - 1], column[top - 2]) < 70);
        Assert.True(Math.Min(column[bottom + 1], column[bottom + 2]) < 70);
    }

    [Theory]
    [InlineData(false, 0x00, 0x00, 0x00, 0.30, 0.50)]
    [InlineData(true, 0xFF, 0xFF, 0xFF, 0.40, 0.60)]
    public void TransparentUsesTheChosenShades(bool dark, int r, int g, int b, double outer, double inner)
    {
        var icon = RingIcon.Render(32, new(1), new(1), RingColors.For(dark, fullColor: false));
        foreach (var (radius, opacity) in new[] { (13.5, outer), (7.5, inner) })
        {
            var i = (16 * 32 + (int)(16 + radius)) * 4;
            Assert.Equal([(byte)r, (byte)g, (byte)b], icon[i..(i + 3)]);
            // The fill sits on the 15% track.
            Assert.InRange(icon[i + 3] / 255.0, opacity + (1 - opacity) * 0.15 - 0.01, opacity + (1 - opacity) * 0.15 + 0.01);
        }
    }

    [Theory]
    [InlineData(false, 0x56A2D6, 0x2F84BF)]
    [InlineData(true, 0x3389C7, 0x75CBF5)]
    public void FullColorUsesTheBrandBlues(bool dark, int outer, int inner)
    {
        var icon = RingIcon.Render(32, new(1), new(1), RingColors.For(dark, fullColor: true));
        foreach (var (radius, rgb) in new[] { (13.5, outer), (7.5, inner) })
        {
            var i = (16 * 32 + (int)(16 + radius)) * 4;
            Assert.Equal([(byte)(rgb >> 16), (byte)(rgb >> 8), (byte)rgb, (byte)255], icon[i..(i + 4)]);
        }
    }
}
