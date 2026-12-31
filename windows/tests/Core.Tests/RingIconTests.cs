using Xunit;

namespace Tokenomics.Core.Tests;

public class RingIconTests
{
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
        var icon = RingIcon.Render(size, new(0.5), new(0));
        var (inner, outer) = (3.75 * size / 16, 6.75 * size / 16);
        Assert.True(At(icon, size, 0.25, inner) > At(icon, size, 0.75, inner) + 60); // right half filled
        Assert.InRange(Math.Abs(At(icon, size, 0.25, outer) - At(icon, size, 0.75, outer)), 0, 1); // long window empty
    }

    [Fact]
    public void FillStopsAtFullAndSurvivesOddNumbers()
    {
        Assert.Equal(RingIcon.Render(16, new(1), new(1)), RingIcon.Render(16, new(4.2), new(1)));
        Assert.Equal(RingIcon.Render(16, new(0), new(0)), RingIcon.Render(16, new(double.NaN), new(-1)));
    }

    [Fact]
    public void PaceDotOnlyWhereItCanBeSeen()
    {
        Assert.Equal(RingIcon.Render(20, new(0.2), new(0.2)), RingIcon.Render(20, new(0.2, 0.6), new(0.2, 0.6)));
        Assert.NotEqual(RingIcon.Render(24, new(0.2), new(0.2)), RingIcon.Render(24, new(0.2, 0.6), new(0.2, 0.6)));
        Assert.Equal(RingIcon.Render(24, new(0.2), null), RingIcon.Render(24, new(0.2, 1), null));
    }

    [Theory]
    [InlineData(24, false)]
    [InlineData(32, false)]
    [InlineData(24, true)]
    [InlineData(32, true)]
    public void PaceDotStandsOutFromTheFillItSitsOn(int size, bool oneWindow)
    {
        var (radius, stroke) = oneWindow ? (5.5, 4.0) : (3.75, 2.0);
        var icon = RingIcon.Render(size, new(0.75, 0.25), oneWindow ? null : new(0));
        // Down the column through the dot at 3 o'clock: fill, clear gap, solid dot, clear gap, fill.
        var x = (int)(size / 2.0 + radius * size / 16);
        var column = Enumerable.Range(0, size).Select(y => icon[y * size + x]).ToList();
        // The fill never goes above 194, so anything over 200 is the dot.
        var (top, bottom) = (column.FindIndex(p => p > 200), column.FindLastIndex(p => p > 200));
        Assert.InRange(bottom - top + 1, stroke * size / 16 - 1, stroke * size / 16 + 1);
        Assert.True(Math.Min(column[top - 1], column[top - 2]) < 70);
        Assert.True(Math.Min(column[bottom + 1], column[bottom + 2]) < 70);
    }
}
