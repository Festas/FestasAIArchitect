package com.festas.ai.bridge;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

/**
 * The recent path of one walker, kept as a bounded ring of points. Pure bookkeeping: it knows no Bukkit class,
 * never sees a player other than the one its caller feeds it, and forgets everything on a world change or a teleport.
 */
final class TrailTracker {
    static final int MAX_POINTS = 256;
    /** A step shorter than this is standing still; it would only add noise to the line. */
    static final double MIN_STEP = 1.5;
    /** Samples are seconds apart, so a longer hop is a teleport or a respawn and must not be drawn as a road. */
    static final double MAX_JUMP = 48;

    private final ArrayDeque<double[]> points = new ArrayDeque<>();
    private String world;

    /** Returns whether the trail changed. */
    synchronized boolean record(String where, double x, double y, double z) {
        if (where == null || !Double.isFinite(x) || !Double.isFinite(y) || !Double.isFinite(z)) return false;
        double[] last = points.peekLast();
        if (!where.equals(world) || last == null) {
            points.clear();
            world = where;
        } else {
            double distance = Math.sqrt((x - last[0]) * (x - last[0]) + (y - last[1]) * (y - last[1]) + (z - last[2]) * (z - last[2]));
            if (distance < MIN_STEP) return false;
            if (distance > MAX_JUMP) points.clear();
        }
        points.addLast(new double[] {x, y, z});
        if (points.size() > MAX_POINTS) points.removeFirst();
        return true;
    }

    synchronized String world() {
        return world;
    }

    synchronized List<double[]> snapshot() {
        List<double[]> copy = new ArrayList<>(points.size());
        for (double[] point : points) copy.add(point.clone());
        return copy;
    }

    synchronized void clear() {
        points.clear();
        world = null;
    }
}
